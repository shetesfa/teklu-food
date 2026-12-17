-- prod-v12 (Tesfa Dec 17, 2026): የሽያጭ ምርት እና የግብዓት ጥሬ እቃ መለያየት
-- product_kind: 'sale' = የሽያጭ ምርት (በ POS ይታያል) / 'ingredient' = የግብዓት ጥሬ እቃ (በ POS አይታይም)
-- MySQL 8 (Plesk) — plain ADD COLUMN

ALTER TABLE products ADD COLUMN product_kind VARCHAR(20) NOT NULL DEFAULT 'ingredient';

-- ነባር ምርቶችን መሙላት: የመሸጫ ዋጋ ያላቸው ወይም የተዘጋጁ ምግቦች (category 4) = የሽያጭ ምርት
UPDATE products SET product_kind = 'sale' WHERE selling_price > 0 OR category_id = 4;
