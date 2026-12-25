<?php
/**
 * ተክሉ ምግብ ቤት — የኢትዮጵያ ካላንደር (JDN Leap-Year Engine)
 * Gregorian (YYYY-MM-DD) <-> Ethiopian Date conversion.
 * Supports ጳጉሜ 5/6 (ዘመነ ዮሐንስ leap years) accurately.
 */

declare(strict_types=1);

const ETH_MONTHS_AM = [
    1 => 'መስከረም', 2 => 'ጥቅምት', 3 => 'ኅዳር', 4 => 'ታኅሣሥ',
    5 => 'ጥር', 6 => 'የካቲት', 7 => 'መጋቢት', 8 => 'ሚያዝያ',
    9 => 'ግንቦት', 10 => 'ሰኔ', 11 => 'ሐምሌ', 12 => 'ነሐሴ',
    13 => 'ጳጉሜ'
];

function get_ethiopian_date(?string $gregorianDate = null): array
{
    $ts = $gregorianDate ? strtotime($gregorianDate) : time();
    if (!$ts) {
        $ts = time();
    }

    $gy = (int)date('Y', $ts);
    $gm = (int)date('m', $ts);
    $gd = (int)date('d', $ts);

    $a = intdiv(14 - $gm, 12);
    $y = $gy + 4800 - $a;
    $m = $gm + 12 * $a - 3;
    $jdn = $gd + intdiv(153 * $m + 2, 5) + 365 * $y + intdiv($y, 4) - intdiv($y, 100) + intdiv($y, 400) - 32045;

    $eth_epoch = 1723856;
    $r = ($jdn - $eth_epoch) % 1461;
    if ($r < 0) {
        $r += 1461;
    }
    $n = ($r % 365) + 365 * intdiv($r, 1460);

    $eth_year = 4 * intdiv($jdn - $eth_epoch, 1461) + intdiv($r, 365) - intdiv($r, 1460);
    $eth_month = intdiv($n, 30) + 1;
    $eth_day = ($n % 30) + 1;
    if ($eth_month > 13) {
        $eth_month = 13;
    }

    $month_name = ETH_MONTHS_AM[$eth_month] ?? '';

    return [
        'day'        => $eth_day,
        'month'      => $eth_month,
        'month_name' => $month_name,
        'year'       => $eth_year,
        'formatted'  => "{$month_name} {$eth_day}, {$eth_year}",
        'short'      => sprintf('%04d-%02d-%02d', $eth_year, $eth_month, $eth_day),
    ];
}

function format_ethiopian_range(string $startGreg, string $endGreg): string
{
    $s = get_ethiopian_date($startGreg)['formatted'];
    $e = get_ethiopian_date($endGreg)['formatted'];
    return ($startGreg === $endGreg) ? $s : "{$s} — {$e}";
}
