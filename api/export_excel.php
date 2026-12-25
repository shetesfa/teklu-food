<?php
/**
 * ተክሉ ምግብ ቤት — ዘመናዊ የ Excel (.xlsx) ሪፖርት አውራጅ API
 * Sheets:
 *   1. ማጠቃለያ እና P&L (Summary & Profit/Loss)
 *   2. የምርቶች ሽያጭ እና ትርፍ (Products Sales, Profit & Current Stock)
 *   3. የቀን ሽያጭ (Daily Sales with Ethiopian & Gregorian Dates)
 *   4. ወጪዎች በምድብ (Expenses by Category)
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/response.php';
require_once __DIR__ . '/../helpers/auth.php';
require_once __DIR__ . '/../helpers/ethiopian_date.php';
require_once __DIR__ . '/../helpers/excel_helper.php';

$user = get_authenticated_user();
$pdo = get_db_connection();

if (!check_permission($user, 'can_view_pl')) {
    send_error('የ Excel ሪፖርት የማውረድ ፈቃድ የለዎትም', 403);
}

$start_date = trim($_GET['start_date'] ?? date('Y-m-01'));
$end_date   = trim($_GET['end_date'] ?? date('Y-m-d'));

if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $start_date) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $end_date)) {
    send_error('ትክክለኛ ቀን ያስገቡ (YYYY-MM-DD)');
}
if ($start_date > $end_date) {
    send_error('የሚጀምርበት ቀን ከሚያልቀው ቀን መብለጥ የለበትም');
}

$ethRange = format_ethiopian_range($start_date, $end_date);
$datePill = "የኢትዮጵያ ቀን: {$ethRange}   |   Gregorian: {$start_date} — {$end_date}";

// 1. Summary & P&L
$stmtSales = $pdo->prepare("
    SELECT COUNT(*) AS sales_count,
           COALESCE(SUM(grand_total), 0) AS revenue,
           COALESCE(SUM(discount), 0) AS discounts
    FROM sales
    WHERE DATE(sale_date) BETWEEN :s AND :e AND status = 'completed'
");
$stmtSales->execute([':s' => $start_date, ':e' => $end_date]);
$salesRow = $stmtSales->fetch() ?: ['sales_count' => 0, 'revenue' => 0, 'discounts' => 0];
$revenue   = (float)$salesRow['revenue'];
$discounts = (float)$salesRow['discounts'];
$salesCnt  = (int)$salesRow['sales_count'];

$stmtCogs = $pdo->prepare("
    SELECT COALESCE(SUM(si.quantity * si.unit_cost), 0)
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    WHERE DATE(s.sale_date) BETWEEN :s AND :e AND s.status = 'completed'
");
$stmtCogs->execute([':s' => $start_date, ':e' => $end_date]);
$cogs = (float)$stmtCogs->fetchColumn();

$grossProfit = round($revenue - $cogs, 2);
$grossMargin = $revenue > 0 ? round(($grossProfit / $revenue) * 100, 2) : 0.0;

$stmtExp = $pdo->prepare("
    SELECT c.name_am AS category_name, COUNT(*) AS cnt, COALESCE(SUM(e.amount), 0) AS total_amount
    FROM expenses e
    JOIN categories c ON c.id = e.category_id
    WHERE DATE(e.expense_date) BETWEEN :s AND :e
    GROUP BY e.category_id, c.id, c.name_am
    ORDER BY total_amount DESC
");
$stmtExp->execute([':s' => $start_date, ':e' => $end_date]);
$expensesByCat = $stmtExp->fetchAll();
$totalExp = 0.0;
foreach ($expensesByCat as &$ec) {
    $ec['total_amount'] = (float)$ec['total_amount'];
    $ec['cnt'] = (int)$ec['cnt'];
    $totalExp += $ec['total_amount'];
}
unset($ec);

$netProfit = round($grossProfit - $totalExp, 2);
$netMargin = $revenue > 0 ? round(($netProfit / $revenue) * 100, 2) : 0.0;

$stmtWth = $pdo->prepare("
    SELECT COALESCE(SUM(amount), 0) FROM withdrawals
    WHERE DATE(withdrawal_date) BETWEEN :s AND :e
");
$stmtWth->execute([':s' => $start_date, ':e' => $end_date]);
$withdrawals = (float)$stmtWth->fetchColumn();

// 2. Product sales, profitability & current stock
$stmtProd = $pdo->prepare("
    SELECT p.name_am, p.unit,
           COALESCE(SUM(si.quantity), 0) AS sold_qty,
           COALESCE(SUM(si.total_price), 0) AS total_sales,
           COALESCE(SUM(si.quantity * si.unit_cost), 0) AS total_cost,
           COALESCE(SUM(si.total_price - (si.quantity * si.unit_cost)), 0) AS profit,
           COALESCE((SELECT SUM(sl.quantity) FROM stock_levels sl WHERE sl.product_id = p.id), 0) AS current_stock
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    JOIN products p ON p.id = si.product_id
    WHERE DATE(s.sale_date) BETWEEN :s AND :e AND s.status = 'completed'
    GROUP BY p.id, p.name_am, p.unit
    ORDER BY total_sales DESC
");
$stmtProd->execute([':s' => $start_date, ':e' => $end_date]);
$products = $stmtProd->fetchAll();

// 3. Daily sales
$stmtDays = $pdo->prepare("
    SELECT DATE(sale_date) AS day, COUNT(*) AS sales_count, COALESCE(SUM(grand_total), 0) AS revenue
    FROM sales
    WHERE DATE(sale_date) BETWEEN :s AND :e AND status = 'completed'
    GROUP BY DATE(sale_date)
    ORDER BY day ASC
");
$stmtDays->execute([':s' => $start_date, ':e' => $end_date]);
$days = $stmtDays->fetchAll();

// Load PhpSpreadsheet if available
$autoload = __DIR__ . '/../vendor/autoload.php';
$hasXlsx = file_exists($autoload) && class_exists('ZipArchive');
if ($hasXlsx) {
    require_once $autoload;
    $hasXlsx = class_exists(\PhpOffice\PhpSpreadsheet\Spreadsheet::class);
}

$safeFile = "teklu_report_{$start_date}_{$end_date}";

if (!$hasXlsx) {
    // Clean UTF-8 BOM CSV fallback if server lacks PhpSpreadsheet/ZipArchive
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="' . $safeFile . '.csv"');
    $out = fopen('php://output', 'w');
    fwrite($out, "\xEF\xBB\xBF");
    fputcsv($out, ['ተክሉ ምግብ ቤት — ሪፖርት', $datePill]);
    fputcsv($out, []);
    fputcsv($out, ['መለኪያ', 'ዋጋ (ብር)']);
    fputcsv($out, ['ጠቅላላ ሽያጭ', $revenue]);
    fputcsv($out, ['ቅናሽ', $discounts]);
    fputcsv($out, ['COGS (የተሸጡ ዕቃዎች ወጪ)', $cogs]);
    fputcsv($out, ['ጠቅላላ ትርፍ', $grossProfit]);
    fputcsv($out, ['የስራ ማስኬጃ ወጪ', $totalExp]);
    fputcsv($out, ['የተጣራ ትርፍ', $netProfit]);
    fputcsv($out, ['የባለቤት መውጣት', $withdrawals]);
    fputcsv($out, ['የሽያጭ ብዛት', $salesCnt]);
    fputcsv($out, []);
    fputcsv($out, ['ምርት', 'መለኪያ', 'የተሸጠ ብዛት', 'ሽያጭ (ብር)', 'ወጪ (ብር)', 'ትርፍ (ብር)', 'ቀሪ ክምችት']);
    foreach ($products as $p) {
        fputcsv($out, [$p['name_am'], $p['unit'], $p['sold_qty'], $p['total_sales'], $p['total_cost'], $p['profit'], $p['current_stock']]);
    }
    fclose($out);
    exit;
}

$spreadsheet = new \PhpOffice\PhpSpreadsheet\Spreadsheet();
$spreadsheet->getProperties()
    ->setCreator('ተክሉ ምግብ ቤት')
    ->setTitle('የፋይናንስና የሽያጭ ሪፖርት')
    ->setDescription($datePill);

// ---- Sheet 1: ማጠቃለያ እና P&L ----
$s1 = $spreadsheet->getActiveSheet();
$s1->setTitle('ማጠቃለያ እና P&L');
foreach ([36, 20, 18] as $i => $w) {
    $col = \PhpOffice\PhpSpreadsheet\Cell\Coordinate::stringFromColumnIndex($i + 1);
    $s1->getColumnDimension($col)->setWidth($w);
}
$r = render_excel_banner($s1, 'የፋይናንስ ማጠቃለያ እና የትርፍና ኪሳራ ሪፖርት (P&L)', $datePill, 1, 3);
$s1->setCellValue([1, $r], 'መለኪያ (Metric)');
$s1->setCellValue([2, $r], 'መጠን (ብር / ቁጥር)');
$s1->setCellValue([3, $r], 'ማስታወሻ');
style_excel_header_row($s1, $r, 3);
$r++;

$summaryRows = [
    ['ጠቅላላ ሽያጭ (Gross Revenue)', $revenue, '#,##0.00', 'የተጠናቀቁ ሽያጮች'],
    ['ቅናሽ (Discounts)', $discounts, '#,##0.00', ''],
    ['የምግብ/እቃ ወጪ (COGS)', $cogs, '#,##0.00', 'የተሸጡ ዕቃዎች ወጪ'],
    ['ጠቅላላ ትርፍ (Gross Profit)', $grossProfit, '#,##0.00', $grossMargin . '%'],
    ['የስራ ማስኬጃ ወጪ (Expenses)', $totalExp, '#,##0.00', 'ከባለቤት መውጣት የተለየ'],
    ['የተጣራ ትርፍ (Net Profit)', $netProfit, '#,##0.00', $netMargin . '%'],
    ['የባለቤት መውጣት (Withdrawals)', $withdrawals, '#,##0.00', 'ከትርፍ ስሌት ውጭ'],
    ['የሽያጭ ብዛት (Receipts)', $salesCnt, '#,##0', 'ደረሰኞች'],
];
foreach ($summaryRows as $idx => $sr) {
    $s1->setCellValue([1, $r], $sr[0]);
    $s1->setCellValue([2, $r], $sr[1]);
    $s1->setCellValue([3, $r], $sr[3]);
    $s1->getStyle([2, $r])->getNumberFormat()->setFormatCode($sr[2]);
    if ($idx === 5) {
        style_excel_total_row($s1, $r, 3, [2]);
    } else {
        style_excel_data_row($s1, $r, 3, $idx % 2 === 0);
    }
    $r++;
}

// ---- Sheet 2: የምርቶች ሽያጭ እና ትርፍ ----
$s2 = $spreadsheet->createSheet();
$s2->setTitle('ምርቶች እና ትርፍ');
foreach ([26, 12, 14, 16, 16, 16, 14] as $i => $w) {
    $col = \PhpOffice\PhpSpreadsheet\Cell\Coordinate::stringFromColumnIndex($i + 1);
    $s2->getColumnDimension($col)->setWidth($w);
}
$r = render_excel_banner($s2, 'የምርቶች ሽያጭ፣ ትርፍ እና ቀሪ ክምችት', $datePill, 1, 7);
$headers2 = ['ምርት', 'መለኪያ', 'የተሸጠ ብዛት', 'ሽያጭ (ብር)', 'ወጪ (ብር)', 'ትርፍ (ብር)', 'ቀሪ ክምችት'];
foreach ($headers2 as $i => $h) {
    $s2->setCellValue([$i + 1, $r], $h);
}
style_excel_header_row($s2, $r, 7);
$r++;

$sumQty = 0.0; $sumSales = 0.0; $sumCost = 0.0; $sumProfit = 0.0;
foreach ($products as $idx => $p) {
    $qty = (float)$p['sold_qty'];
    $sal = (float)$p['total_sales'];
    $cst = (float)$p['total_cost'];
    $prf = (float)$p['profit'];
    $stk = (float)$p['current_stock'];
    $sumQty += $qty; $sumSales += $sal; $sumCost += $cst; $sumProfit += $prf;

    $s2->setCellValue([1, $r], $p['name_am']);
    $s2->setCellValue([2, $r], $p['unit']);
    $s2->setCellValue([3, $r], $qty);
    $s2->setCellValue([4, $r], $sal);
    $s2->setCellValue([5, $r], $cst);
    $s2->setCellValue([6, $r], $prf);
    $s2->setCellValue([7, $r], $stk);
    foreach ([3, 4, 5, 6, 7] as $mc) {
        $s2->getStyle([$mc, $r])->getNumberFormat()->setFormatCode('#,##0.00');
    }
    style_excel_data_row($s2, $r, 7, $idx % 2 === 0);
    $r++;
}
$s2->setCellValue([1, $r], 'ድምር (TOTAL)');
$s2->setCellValue([3, $r], $sumQty);
$s2->setCellValue([4, $r], $sumSales);
$s2->setCellValue([5, $r], $sumCost);
$s2->setCellValue([6, $r], $sumProfit);
style_excel_total_row($s2, $r, 7, [3, 4, 5, 6]);

// ---- Sheet 3: የቀን ሽያጭ ----
$s3 = $spreadsheet->createSheet();
$s3->setTitle('የቀን ሽያጭ');
foreach ([24, 16, 14, 18] as $i => $w) {
    $col = \PhpOffice\PhpSpreadsheet\Cell\Coordinate::stringFromColumnIndex($i + 1);
    $s3->getColumnDimension($col)->setWidth($w);
}
$r = render_excel_banner($s3, 'የዕለት ሽያጭ ዝርዝር (Daily Sales)', $datePill, 1, 4);
foreach (['የኢትዮጵያ ቀን', 'ግሪጎሪያን ቀን', 'የሽያጭ ብዛት', 'ጠቅላላ ሽያጭ (ብር)'] as $i => $h) {
    $s3->setCellValue([$i + 1, $r], $h);
}
style_excel_header_row($s3, $r, 4);
$r++;

$dayCntSum = 0; $dayRevSum = 0.0;
foreach ($days as $idx => $d) {
    $eth = get_ethiopian_date($d['day'])['formatted'];
    $cnt = (int)$d['sales_count'];
    $rev = (float)$d['revenue'];
    $dayCntSum += $cnt; $dayRevSum += $rev;

    $s3->setCellValue([1, $r], $eth);
    $s3->setCellValue([2, $r], $d['day']);
    $s3->setCellValue([3, $r], $cnt);
    $s3->setCellValue([4, $r], $rev);
    $s3->getStyle([4, $r])->getNumberFormat()->setFormatCode('#,##0.00');
    style_excel_data_row($s3, $r, 4, $idx % 2 === 0);
    $r++;
}
$s3->setCellValue([1, $r], 'ድምር (TOTAL)');
$s3->setCellValue([3, $r], $dayCntSum);
$s3->setCellValue([4, $r], $dayRevSum);
style_excel_total_row($s3, $r, 4, [4]);

// ---- Sheet 4: ወጪዎች በምድብ ----
$s4 = $spreadsheet->createSheet();
$s4->setTitle('ወጪዎች በምድብ');
foreach ([30, 14, 18] as $i => $w) {
    $col = \PhpOffice\PhpSpreadsheet\Cell\Coordinate::stringFromColumnIndex($i + 1);
    $s4->getColumnDimension($col)->setWidth($w);
}
$r = render_excel_banner($s4, 'የስራ ማስኬጃ ወጪዎች በምድብ (Expenses)', $datePill, 1, 3);
foreach (['የወጪ ምድብ', 'ብዛት', 'ጠቅላላ መጠን (ብር)'] as $i => $h) {
    $s4->setCellValue([$i + 1, $r], $h);
}
style_excel_header_row($s4, $r, 3);
$r++;

foreach ($expensesByCat as $idx => $ec) {
    $s4->setCellValue([1, $r], $ec['category_name']);
    $s4->setCellValue([2, $r], $ec['cnt']);
    $s4->setCellValue([3, $r], $ec['total_amount']);
    $s4->getStyle([3, $r])->getNumberFormat()->setFormatCode('#,##0.00');
    style_excel_data_row($s4, $r, 3, $idx % 2 === 0);
    $r++;
}
$s4->setCellValue([1, $r], 'ድምር (TOTAL)');
$s4->setCellValue([3, $r], $totalExp);
style_excel_total_row($s4, $r, 3, [3]);

$spreadsheet->setActiveSheetIndex(0);

header('Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
header('Content-Disposition: attachment; filename="' . $safeFile . '.xlsx"');
header('Cache-Control: max-age=0');
$writer = new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($spreadsheet);
$writer->save('php://output');
exit;
