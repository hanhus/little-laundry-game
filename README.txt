LITTLE LAUNDRY V48 WEB EDITION

1. Cai Node.js 20+.
2. Copy .env.example thanh .env va dien GEMINI_API_KEY.
3. Chay: npm install
4. Chay: npm start
5. Mo: http://localhost:8787

Web/Render:
- Push to GitHub, tao Web Service tren Render hoac dung render.yaml.
- Dat bien GEMINI_API_KEY trong Environment cua Render.
- Game dung /api/npc-chat nen khong con phu thuoc localhost khi deploy.

Database:
- SQLite tu tao tai data/little_laundry.db.
- Moi trinh duyet co device ID rieng va save len server moi 15 giay.
- Luu tien, ngay, vat tu, progression, doanh thu va review.

V48 gameplay:
- Tien khoi dau 120 xu.
- Tu chon che do say: nhiet thap / tieu chuan / nhiet cao.
- Sai che do co the giam chat luong hoac lam hu do.
- Hu do => den tien, review bi anh huong.
- Responsive tu man hinh nho ~iPhone 6/SE den cac iPhone doi moi, co safe-area/notch.
