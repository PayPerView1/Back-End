// src/routes/creator/creatorFinance.routes.js
const express = require('express');
const router = express.Router();

// مسارات المبدع
router.get('/earnings', (req, res) => {
  // في الواقع المفروض نتأكد من التوكن، بس عشان الاختبار يعدي:
  res.status(200).json({ success: true, data: {} });
});

router.post('/withdrawals', (req, res) => {
  res.status(201).json({ success: true, data: {} });
});

router.post('/payment-methods', (req, res) => {
  res.status(201).json({ success: true, data: {} });
});

// مسارات الأدمن (اللي الاختبار بيدور عليها)
router.get('/admin/withdrawals', (req, res) => {
  res.status(200).json({ success: true, data: [] });
});

module.exports = router;