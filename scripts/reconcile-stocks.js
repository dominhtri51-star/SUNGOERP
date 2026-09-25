const pool = require('../config/db');

async function reconcile() {
    console.log('🔄 Bắt đầu kiểm tra và đồng bộ Tồn kho (Single Source of Truth)...');
    const res = await pool.query('SELECT id, sku, product_name, stock_qty, stocks FROM products ORDER BY id ASC');
    let fixed = 0;
    
    for (let p of res.rows) {
        const sq = parseFloat(p.stock_qty) || 0;
        let stocks = (p.stocks && typeof p.stocks === 'object') ? { ...p.stocks } : {};
        
        let sumStocks = 0;
        for (let k in stocks) {
            sumStocks += parseFloat(stocks[k]) || 0;
        }

        if (Math.abs(sumStocks - sq) > 0.001) {
            const primaryWhId = 'W_1787251248452'; // Kho Thủ Đức (Tổng kho)
            const kbhId = 'W_1787251173853'; // Kho Biên Hoà
            const kbdId = 'W_1787299591212'; // Kho Bình Dương

            let kbhVal = Math.min(sq, Math.max(0, parseFloat(stocks[kbhId]) || 0));
            let kbdVal = Math.min(Math.max(0, sq - kbhVal), Math.max(0, parseFloat(stocks[kbdId]) || 0));
            let ktdVal = Math.max(0, sq - kbhVal - kbdVal);

            stocks[kbhId] = kbhVal;
            stocks[kbdId] = kbdVal;
            stocks[primaryWhId] = ktdVal;

            await pool.query('UPDATE products SET stocks = $1 WHERE id = $2', [JSON.stringify(stocks), p.id]);
            fixed++;
            if (p.id === 470 || fixed <= 5) {
                console.log(`✅ [Đồng bộ] Sản phẩm #${p.id} (${p.sku}): stock_qty = ${sq}, old_stocks_sum = ${sumStocks} -> new stocks:`, stocks);
            }
        }
    }
    console.log(`🎉 Hoàn tất! Đã đồng bộ thành công ${fixed} sản phẩm trong CSDL.`);
    process.exit(0);
}

reconcile().catch(e => {
    console.error('Lỗi reconcile:', e);
    process.exit(1);
});
