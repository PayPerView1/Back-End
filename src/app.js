// src/app.js
const express = require('express');
const cors = require('cors');
const path = require('path');
const passport = require('passport');

require('./config/passport');

const authRoutes = require('./routes/authRoutes');
const profileRoutes = require('./routes/profileRoutes');
const campaignDraftRoutes = require('./routes/campaign/campaignDraft.routes');
const campaignCreationRoutes = require('./routes/campaign/campaignCreation.routes');
const campaignManagementRoutes= require('./routes/campaign/campaignManagement.routes');
const campaignCategoryRoutes  = require('./routes/campaign/campaignCategory.routes');
const chatRoutes = require('./routes/ai/chat.routes');

// Wallet imports
const walletFundingRoutes      = require('./routes/wallet/walletFunding.routes');
const transactionHistoryRoutes = require('./routes/wallet/transactionHistory.routes');
const walletRefundRoutes       = require('./routes/wallet/walletRefund.routes');
const campaignBudgetRoutes     = require('./routes/wallet/campaignBudget.routes');
const walletAdminRoutes        = require('./routes/admin/walletAdmin.routes');

// Sprint 4 imports
const campaignDiscoveryRoutes  = require('./routes/campaign/campaignDiscovery.routes');
const applicationRoutes        = require('./routes/application/application.routes');
const reportRoutes             = require('./routes/moderation/report.routes');
const favoriteRoutes           = require('./routes/creator/favorite.routes');
const creatorPreferencesRoutes = require('./routes/creator/creatorPreferences.routes');
const notificationRoutes       = require('./routes/notification/notification.routes');

// Sprint 5 imports
const materialRoutes        = require('./routes/material/material.routes');
const submissionRoutes      = require('./routes/submission/submission.routes');
const submissionAdminRoutes = require('./routes/admin/submissionAdmin.routes');
const submissionViewsRoutes = require('./routes/submission/submissionViews.routes'); // ← إضافة جديدة

// ⚠️ [جديد - PR #38] - مسارات المالية للمبدع
const creatorFinanceRoutes = require('./routes/creator/creatorFinance.routes'); 

const app = express();
app.use(passport.initialize());

// Middlewares أساسية
app.use(cors());
app.set('trust proxy', 1);

// ⚠️ لازم يجي قبل express.json() — عشان PayPal webhook يحتاج raw body للتحقق من الـ signature
app.use(
  '/api/v1/wallet/paypal/webhook',
  express.raw({ type: 'application/json' })
);

app.use(                                           // ← جديد
  '/api/v1/wallet/moyasar/webhook',
  express.raw({ type: 'application/json' })
);

app.use(express.json()); // لقراءة البيانات القادمة بصيغة JSON

// مسار تجريبي (Health Check)
app.get('/', (req, res) => {
  res.send('Halal Clipping API is Running...');
});

// ==========================================
// ربط المسارات (Routing)
// ==========================================

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/profile', profileRoutes);

// Wallet routes
app.use('/api/v1/wallet/transactions', transactionHistoryRoutes);
app.use('/api/v1/wallet', walletRefundRoutes);   
app.use('/api/v1/wallet', walletFundingRoutes); 
app.use('/api/v1/admin/wallet', walletAdminRoutes);

// Admin submissions
app.use('/api/v1', submissionAdminRoutes);

// ==========================================
// Sprint 4 & 5 Routes
// ⚠️ مهم جداً: هذه المسارات لازم تترتب قبل مسارات الـ Campaigns الأساسية
// ==========================================
app.use('/api/v1', campaignDiscoveryRoutes);   
app.use('/api/v1', applicationRoutes);         
app.use('/api/v1', reportRoutes);              
app.use('/api/v1/favorites', favoriteRoutes);
app.use('/api/v1/creator/preferences', creatorPreferencesRoutes);
app.use('/api/v1/notifications', notificationRoutes);

// Material & Submission routes
app.use('/api/v1', materialRoutes);
app.use('/api/v1', submissionRoutes);
app.use('/api/v1', submissionViewsRoutes); // ← إضافة جديدة

// ==========================================
// مسارات الـ Campaigns 
// ⚠️ الترتيب هنا حساس جداً (Static before Dynamic)
// ==========================================

// 1. المسارات الثابتة (Static) - لازم تيجي الأول عشان متتخبطش مع الـ ID
app.use('/api/v1/campaigns/categories', campaignCategoryRoutes); 
app.use('/api/v1/campaigns/drafts', campaignDraftRoutes);

// 2. مسارات الميزانية (بتاخد campaignId كـ Parameter)
app.use('/api/v1/campaigns/:campaignId', campaignBudgetRoutes);

// 3. المسارات العامة (اللي ممكن تحتوي على /:id)
app.use('/api/v1/campaigns', campaignCreationRoutes);
app.use('/api/v1/campaigns', campaignManagementRoutes);

// ==========================================
// مسارات الـ AI والمالية للمبدع
// ==========================================
app.use('/api/v1/chat', chatRoutes);
app.use('/api/v1/creator', creatorFinanceRoutes); 

// Backward compatibility للمسارات القديمة
app.use('/api/v1/categories', campaignCategoryRoutes); 

module.exports = app;