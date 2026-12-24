-- ቀላል አሰራር (Simple shop mode): ምርት ክምችት ይከታተል ወይስ አይከታተል
-- track_stock = 0 (ነባሪ): ሽያጭ ክምችት አይፈትሽም፣ አይቀንስምም። track_stock = 1: እንደ ቀድሞው ክምችት ይከታተላል።
-- ምንም ዳታ አይሰረዝም። MySQL 8 (Plesk) — plain ADD COLUMN (አንድ ጊዜ ብቻ ያስኪዱ)

ALTER TABLE products ADD COLUMN track_stock TINYINT(1) NOT NULL DEFAULT 0;

-- ካርድ ወደ ካርድ ማስተላለፍ: አዲስ የግብይት ዓይነቶች (ነባር ዳታ አይነካም)
ALTER TABLE card_transactions MODIFY COLUMN tx_type ENUM('topup','purchase','refund','adjustment','transfer_out','transfer_in') NOT NULL;
