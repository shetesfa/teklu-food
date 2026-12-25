<?php
/**
 * ተክሉ ምግብ ቤት — ዘመናዊ Excel (.xlsx) ማስዋቢያ ረዳት (PhpSpreadsheet)
 * Royal Spectrum Banner + Emerald/Gold accents matching Teklu branding.
 */

declare(strict_types=1);

function render_excel_gradient_row($sheet, int $row, int $colStart, int $colEnd, bool $reverse = false): void
{
    $palette = ['059669', '10B981', 'F59E0B', '0EA5E9', '6366F1', '0F172A'];
    if ($reverse) {
        $palette = array_reverse($palette);
    }
    $Fill = \PhpOffice\PhpSpreadsheet\Style\Fill::class;
    $count = count($palette);
    for ($c = $colStart; $c <= $colEnd; $c++) {
        $color = $palette[($c - $colStart) % $count];
        $cell = $sheet->getCell([$c, $row]);
        $cell->getStyle()->getFill()
            ->setFillType($Fill::FILL_SOLID)
            ->getStartColor()->setRGB($color);
    }
    $sheet->getRowDimension($row)->setRowHeight(6);
}

function render_excel_banner($sheet, string $reportTitle, string $dateRangeText, int $startRow = 1, int $colCount = 6): int
{
    $Fill = \PhpOffice\PhpSpreadsheet\Style\Fill::class;
    $Alignment = \PhpOffice\PhpSpreadsheet\Style\Alignment::class;

    $row = $startRow;
    render_excel_gradient_row($sheet, $row, 1, $colCount, false);
    $row++;

    // Main title
    $sheet->mergeCells([1, $row, $colCount, $row]);
    $titleCell = $sheet->getCell([1, $row]);
    $titleCell->setValue(defined('APP_NAME_AM') ? APP_NAME_AM : 'ተክሉ ምግብ ቤት');
    $titleCell->getStyle()->getFont()->setBold(true)->setSize(18)->getColor()->setRGB('FBBF24');
    $titleCell->getStyle()->getFill()->setFillType($Fill::FILL_SOLID)->getStartColor()->setRGB('0F172A');
    $titleCell->getStyle()->getAlignment()
        ->setHorizontal($Alignment::HORIZONTAL_CENTER)
        ->setVertical($Alignment::VERTICAL_CENTER);
    $sheet->getRowDimension($row)->setRowHeight(30);
    $row++;

    // Subtitle
    $sheet->mergeCells([1, $row, $colCount, $row]);
    $subCell = $sheet->getCell([1, $row]);
    $subCell->setValue($reportTitle);
    $subCell->getStyle()->getFont()->setBold(true)->setSize(13)->getColor()->setRGB('F8FAFC');
    $subCell->getStyle()->getFill()->setFillType($Fill::FILL_SOLID)->getStartColor()->setRGB('065F46');
    $subCell->getStyle()->getAlignment()
        ->setHorizontal($Alignment::HORIZONTAL_CENTER)
        ->setVertical($Alignment::VERTICAL_CENTER);
    $sheet->getRowDimension($row)->setRowHeight(24);
    $row++;

    // Date pill badge
    $sheet->mergeCells([1, $row, $colCount, $row]);
    $pillCell = $sheet->getCell([1, $row]);
    $pillCell->setValue($dateRangeText);
    $pillCell->getStyle()->getFont()->setBold(true)->setSize(10)->getColor()->setRGB('0F172A');
    $pillCell->getStyle()->getFill()->setFillType($Fill::FILL_SOLID)->getStartColor()->setRGB('F59E0B');
    $pillCell->getStyle()->getAlignment()
        ->setHorizontal($Alignment::HORIZONTAL_CENTER)
        ->setVertical($Alignment::VERTICAL_CENTER);
    $sheet->getRowDimension($row)->setRowHeight(22);
    $row++;

    render_excel_gradient_row($sheet, $row, 1, $colCount, true);
    $row++;

    return $row;
}

function style_excel_header_row($sheet, int $row, int $colCount): void
{
    $Fill = \PhpOffice\PhpSpreadsheet\Style\Fill::class;
    $Border = \PhpOffice\PhpSpreadsheet\Style\Border::class;
    $Alignment = \PhpOffice\PhpSpreadsheet\Style\Alignment::class;

    for ($c = 1; $c <= $colCount; $c++) {
        $cell = $sheet->getCell([$c, $row]);
        $cell->getStyle()->getFill()->setFillType($Fill::FILL_SOLID)->getStartColor()->setRGB('1E1B4B');
        $cell->getStyle()->getFont()->setBold(true)->setSize(11)->getColor()->setRGB('FDE68A');
        $cell->getStyle()->getBorders()->getAllBorders()
            ->setBorderStyle($Border::BORDER_THIN)
            ->getColor()->setRGB('4338CA');
        $cell->getStyle()->getAlignment()
            ->setHorizontal($Alignment::HORIZONTAL_CENTER)
            ->setVertical($Alignment::VERTICAL_CENTER);
    }
    $sheet->getRowDimension($row)->setRowHeight(26);
}

function style_excel_data_row($sheet, int $row, int $colCount, bool $isEven): void
{
    $Fill = \PhpOffice\PhpSpreadsheet\Style\Fill::class;
    $Border = \PhpOffice\PhpSpreadsheet\Style\Border::class;

    $bg = $isEven ? 'FEF9C3' : 'E0F2FE';
    for ($c = 1; $c <= $colCount; $c++) {
        $cell = $sheet->getCell([$c, $row]);
        $cell->getStyle()->getFill()->setFillType($Fill::FILL_SOLID)->getStartColor()->setRGB($bg);
        $cell->getStyle()->getBorders()->getAllBorders()
            ->setBorderStyle($Border::BORDER_THIN)
            ->getColor()->setRGB('94A3B8');
        $cell->getStyle()->getFont()->setSize(10)->getColor()->setRGB('0F172A');
    }
    $sheet->getRowDimension($row)->setRowHeight(22);
}

function style_excel_total_row($sheet, int $row, int $colCount, array $moneyCols = []): void
{
    $Fill = \PhpOffice\PhpSpreadsheet\Style\Fill::class;
    $Border = \PhpOffice\PhpSpreadsheet\Style\Border::class;

    for ($c = 1; $c <= $colCount; $c++) {
        $cell = $sheet->getCell([$c, $row]);
        $cell->getStyle()->getFill()->setFillType($Fill::FILL_SOLID)->getStartColor()->setRGB('F59E0B');
        $cell->getStyle()->getFont()->setBold(true)->setSize(11)->getColor()->setRGB('0F172A');
        $cell->getStyle()->getBorders()->getAllBorders()
            ->setBorderStyle($Border::BORDER_THIN)
            ->getColor()->setRGB('0F172A');
        if (in_array($c, $moneyCols, true)) {
            $cell->getStyle()->getNumberFormat()->setFormatCode('#,##0.00');
        }
    }
    $sheet->getRowDimension($row)->setRowHeight(25);
}
