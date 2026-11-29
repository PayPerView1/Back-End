// src/services/submission/submissionReview.service.js
const mongoose = require('mongoose');
const Submission = require('../../models/submission');
const Campaign = require('../../models/campaign');
const { AppError } = require('../../utils/errors');
const { parsePagination, buildPageMeta } = require('../../utils/paginate.utils');
const {
  notifyCreatorApproved,
  notifyCreatorRejected,
  notifyCreatorEditsRequested,
  notifyBrandNewSubmission,
} = require('./submissionNotifications.service');

// ============================================
// Helpers
// ============================================
const computeDisplayStatus = (s) => {
  if (s.status === 'WITHDRAWN') return 'WITHDRAWN';
  if (s.status === 'APPROVED') return 'APPROVED';
  if (s.status === 'REJECTED') {
    if (s.rejectedBy === 'AI') return 'AI_REJECTED';
    return 'REJECTED';
  }
  if (s.status === 'SUBMITTED') return 'PROCESSING';
  if (s.status === 'UNDER_REVIEW') {
    if (s.adminReview && s.adminReview.queuedAt && !s.adminReview.decidedAt) {
      return 'MANUAL_REVIEW';
    }
    if (s.advertiserReview && s.advertiserReview.status === 'PENDING') {
      return 'AWAITING_ADVERTISER';
    }
    if (s.advertiserReview && s.advertiserReview.status === 'CHANGES_REQUESTED') {
      return 'CHANGES_REQUESTED';
    }
  }
  return s.status;
};

const toSubmissionListItem = (s, { includeCreator = false } = {}) => {
  const campaign = s.campaignId && typeof s.campaignId === 'object' ? s.campaignId : null;
  const advertiser =
    campaign && campaign.advertiserId && typeof campaign.advertiserId === 'object'
      ? campaign.advertiserId
      : null;

  const base = {
    id: s._id,
    code: s.code || null,
    campaign: campaign
      ? {
          id: campaign._id,
          name: campaign.name,
          brand: advertiser
            ? {
                id: advertiser._id,
                name: advertiser.fullName,
                logo: advertiser.profilePicture || null,
              }
            : null,
        }
      : null,
    platform: s.platform,
    postUrl: s.postUrl,
    displayStatus: computeDisplayStatus(s),
    status: s.status,
    aiScore: s.aiReview?.score ?? null,
    attempt: s.attempt || 1,
    submittedAt: s.submittedAt,
    reviewDeadlineAt: s.reviewDeadlineAt || null,
    preview: {
      caption: s.caption || s.postUrl || 'Preview caption',
      thumbnailUrl: s.thumbnailUrl || null,
    },
    checks: s.aiReview?.checks || [],
    summary: s.aiReview?.summary || { total: 0, passed: 0, failed: 0, needsReview: 0 },
  };

  if (includeCreator && s.creatorId && typeof s.creatorId === 'object') {
    base.creator = {
      id: s.creatorId._id,
      fullName: s.creatorId.fullName,
      profilePicture: s.creatorId.profilePicture || null,
      country: s.creatorId.country || null,
      city: s.creatorId.city || null,
    };
  }

  if (s.adminReview) {
    base.manualReview = {
      reasonCode: s.adminReview.reasonCode || null,
      queuedAt: s.adminReview.queuedAt || null,
    };
  }

  return base;
};

const displayStatusToFilter = (displayStatus) => {
  switch (displayStatus) {
    case 'PROCESSING':
      return { status: 'SUBMITTED' };
    case 'AI_REJECTED':
      return { status: 'REJECTED', rejectedBy: 'AI' };
    case 'MANUAL_REVIEW':
      return {
        status: 'UNDER_REVIEW',
        'adminReview.queuedAt': { $ne: null },
        'adminReview.decidedAt': null,
      };
    case 'AWAITING_ADVERTISER':
      return {
        status: 'UNDER_REVIEW',
        'advertiserReview.status': 'PENDING',
        'adminReview.queuedAt': null,
      };
    case 'CHANGES_REQUESTED':
      return {
        status: 'UNDER_REVIEW',
        'advertiserReview.status': 'CHANGES_REQUESTED',
      };
    case 'APPROVED':
      return { status: 'APPROVED' };
    case 'REJECTED':
      return { status: 'REJECTED', rejectedBy: { $in: ['ADVERTISER', 'ADMIN'] } };
    case 'WITHDRAWN':
      return { status: 'WITHDRAWN' };
    default:
      return {};
  }
};

const loadOwnedCampaign = async (campaignId, advertiserId) => {
  if (!mongoose.Types.ObjectId.isValid(campaignId)) {
    throw new AppError('Campaign not found', 'NOT_FOUND');
  }
  const campaign = await Campaign.findById(campaignId).lean();
  if (!campaign) {
    throw new AppError('Campaign not found', 'NOT_FOUND');
  }
  if (campaign.advertiserId.toString() !== advertiserId.toString()) {
    throw new AppError('You are not authorized to access this campaign', 'FORBIDDEN');
  }
  return campaign;
};

// ============================================
// 1. GET /campaigns/:campaignId/submissions — BRAND
// ============================================
const getCampaignSubmissions = async (campaignId, advertiserId, filters = {}) => {
  const campaign = await loadOwnedCampaign(campaignId, advertiserId);

  const { page, perPage, skip } = parsePagination(filters, {
    defaultPerPage: 20,
    maxPerPage: 50,
  });

  const displayStatus = filters.displayStatus || 'AWAITING_ADVERTISER';

  const query = { campaignId: campaign._id };

  if (displayStatus === 'ALL') {
    query.status = { $nin: ['SUBMITTED'] }; 
    query['adminReview.queuedAt'] = null; 
    query.$or = [
      { 'adminReview.queuedAt': null },
      { 'adminReview.decidedAt': { $ne: null } }
    ];
  } else {
    Object.assign(query, displayStatusToFilter(displayStatus));
  }

  const [submissions, total] = await Promise.all([
    Submission.find(query)
      .sort({ submittedAt: -1 })
      .skip(skip)
      .limit(perPage)
      .populate('campaignId', 'name advertiserId')
      .populate({
        path: 'campaignId',
        populate: { path: 'advertiserId', select: 'fullName profilePicture' },
      })
      .populate('creatorId', 'fullName profilePicture country city')
      .lean(),
    Submission.countDocuments(query),
  ]);

  const data = submissions.map((s) =>
    toSubmissionListItem(s, { includeCreator: true })
  );

  return {
    data,
    pagination: buildPageMeta(total, page, perPage),
  };
};

// ============================================
// 2. PUT /submissions/:id/review — BRAND
// ============================================
const reviewSubmission = async (submissionId, advertiserId, { decision, note }) => {
  if (!mongoose.Types.ObjectId.isValid(submissionId)) {
    throw new AppError('Submission not found', 'NOT_FOUND');
  }

  const submission = await Submission.findById(submissionId)
    .populate('campaignId')
    .populate('creatorId', 'fullName email');

  if (!submission) {
    throw new AppError('Submission not found', 'NOT_FOUND');
  }

  const campaign = submission.campaignId;
  if (!campaign) {
    throw new AppError('Campaign not found', 'NOT_FOUND');
  }

  if (campaign.advertiserId.toString() !== advertiserId.toString()) {
    throw new AppError('You are not authorized to review this submission', 'FORBIDDEN');
  }

  if (campaign.isSuspended === true) {
    throw new AppError('This campaign is currently suspended', 'CAMPAIGN_SUSPENDED');
  }

  const displayStatus = computeDisplayStatus(submission);
  if (displayStatus !== 'AWAITING_ADVERTISER') {
    throw new AppError('Submission is not awaiting your review', 'SUBMISSION_ALREADY_REVIEWED');
  }

  const now = new Date();

  // APPROVE
  if (decision === 'APPROVE') {
    const updated = await Submission.findOneAndUpdate(
      {
        _id: submission._id,
        status: 'UNDER_REVIEW',
        'advertiserReview.status': 'PENDING',
      },
      {
        $set: {
          status: 'APPROVED',
          approvedAt: now,
          reviewedAt: now,
          'advertiserReview.status': 'APPROVED',
          'advertiserReview.reviewedAt': now,
          'advertiserReview.reviewedBy': advertiserId,
          'advertiserReview.note': note || null,
        },
      },
      { new: true }
    );

    if (!updated) {
      throw new AppError('Submission is not awaiting your review', 'SUBMISSION_ALREADY_REVIEWED');
    }

    await Campaign.updateOne(
      { _id: campaign._id },
      { $inc: { 'stats.totalApprovedVideos': 1 } }
    );

    try {
      await notifyCreatorApproved(updated, campaign, { auto: false });
    } catch (err) {
      console.error('[submissionReview.service] notify approved failed:', err.message);
    }

    return {
      id: updated._id,
      status: 'APPROVED',
      displayStatus: 'APPROVED',
      reviewedAt: now,
    };
  }

  // REQUEST_EDITS
  if (decision === 'REQUEST_EDITS') {
    const updated = await Submission.findOneAndUpdate(
      {
        _id: submission._id,
        status: 'UNDER_REVIEW',
        'advertiserReview.status': 'PENDING',
      },
      {
        $set: {
          status: 'REJECTED',
          rejectedBy: 'ADVERTISER',
          reviewedAt: now,
          linkLocked: false,
          'advertiserReview.status': 'CHANGES_REQUESTED',
          'advertiserReview.reviewedAt': now,
          'advertiserReview.reviewedBy': advertiserId,
          'advertiserReview.note': note,
          rejectionReasons: [{ code: 'EDITS_REQUESTED', note: note || null }],
        },
      },
      { new: true }
    );

    if (!updated) {
      throw new AppError('Submission is not awaiting your review', 'SUBMISSION_ALREADY_REVIEWED');
    }

    try {
      await notifyCreatorEditsRequested(updated, campaign, { note });
    } catch (err) {
      console.error('[submissionReview.service] notify edits requested failed:', err.message);
    }

    return {
      id: updated._id,
      status: 'REJECTED',
      displayStatus: 'CHANGES_REQUESTED',
      reviewedAt: now,
    };
  }

  // REJECT
  const updated = await Submission.findOneAndUpdate(
    {
      _id: submission._id,
      status: 'UNDER_REVIEW',
      'advertiserReview.status': 'PENDING',
    },
    {
      $set: {
        status: 'REJECTED',
        rejectedBy: 'ADVERTISER',
        reviewedAt: now,
        linkLocked: false,
        'advertiserReview.status': 'REJECTED',
        'advertiserReview.reviewedAt': now,
        'advertiserReview.reviewedBy': advertiserId,
        'advertiserReview.note': note,
      },
    },
    { new: true }
  );

  if (!updated) {
    throw new AppError('Submission is not awaiting your review', 'SUBMISSION_ALREADY_REVIEWED');
  }

  try {
    await notifyCreatorRejected(updated, campaign, { note });
  } catch (err) {
    console.error('[submissionReview.service] notify rejected failed:', err.message);
  }

  return {
    id: updated._id,
    status: 'REJECTED',
    displayStatus: 'REJECTED',
    reviewedAt: now,
  };
};

// ============================================
// 2.1 Bulk Approve & Bulk Review
// ============================================
const bulkApproveSubmissions = async (campaignId, advertiserId, submissionIds) => {
  const campaign = await loadOwnedCampaign(campaignId, advertiserId);
  
  const submissions = await Submission.find({
    _id: { $in: submissionIds },
    campaignId: campaign._id,
    status: 'UNDER_REVIEW',
    'advertiserReview.status': 'PENDING',
  }).populate('creatorId', 'fullName email');

  if (submissions.length !== submissionIds.length) {
    throw new AppError('Some submissions are not awaiting review', 'SUBMISSION_ALREADY_REVIEWED');
  }

  const now = new Date();
  const ids = submissions.map(s => s._id);

  await Submission.updateMany(
    { _id: { $in: ids } },
    {
      $set: {
        status: 'APPROVED',
        approvedAt: now,
        reviewedAt: now,
        'advertiserReview.status': 'APPROVED',
        'advertiserReview.reviewedAt': now,
        'advertiserReview.reviewedBy': advertiserId,
      },
    }
  );

  await Campaign.updateOne(
    { _id: campaign._id },
    { $inc: { 'stats.totalApprovedVideos': ids.length } }
  );

  for (const sub of submissions) {
    try {
      await notifyCreatorApproved(sub, campaign, { auto: false });
    } catch (err) {
      console.error('[submissionReview.service] bulk approve notify failed:', err.message);
    }
  }

  return { approvedCount: ids.length };
};

const bulkReviewSubmissions = async (campaignId, advertiserId, { submissionIds, decision, note }) => {
  const campaign = await loadOwnedCampaign(campaignId, advertiserId);

  if (decision === 'APPROVE') {
    return bulkApproveSubmissions(campaignId, advertiserId, submissionIds);
  }

  const submissions = await Submission.find({
    _id: { $in: submissionIds },
    campaignId: campaign._id,
    status: 'UNDER_REVIEW',
    'advertiserReview.status': 'PENDING',
  }).populate('creatorId', 'fullName email');

  if (submissions.length !== submissionIds.length) {
    throw new AppError('Some submissions are not awaiting review', 'SUBMISSION_ALREADY_REVIEWED');
  }

  const now = new Date();
  const ids = submissions.map(s => s._id);

  await Submission.updateMany(
    { _id: { $in: ids } },
    {
      $set: {
        status: 'REJECTED',
        rejectedBy: 'ADVERTISER',
        reviewedAt: now,
        linkLocked: false,
        'advertiserReview.status': 'REJECTED',
        'advertiserReview.reviewedAt': now,
        'advertiserReview.reviewedBy': advertiserId,
        'advertiserReview.note': note,
      },
    }
  );

  for (const sub of submissions) {
    try {
      await notifyCreatorRejected(sub, campaign, { note });
    } catch (err) {
      console.error('[submissionReview.service] bulk reject notify failed:', err.message);
    }
  }

  return { rejectedCount: ids.length };
};

// ============================================
// 3. GET /admin/submissions/manual-review — ADMIN
// ============================================
const getManualReviewQueue = async (filters = {}) => {
  const { page, perPage, skip } = parsePagination(filters, {
    defaultPerPage: 20,
    maxPerPage: 50,
  });

  const query = {
    status: 'UNDER_REVIEW',
    'adminReview.queuedAt': { $ne: null },
    'adminReview.decidedAt': null,
    'adminReview.decision': null,
  };

  const [submissions, total] = await Promise.all([
    Submission.find(query)
      .sort({ 'adminReview.queuedAt': 1 })
      .skip(skip)
      .limit(perPage)
      .populate('campaignId', 'name advertiserId')
      .populate('creatorId', 'fullName profilePicture country city')
      .lean(),
    Submission.countDocuments(query),
  ]);

  const data = submissions.map((s) => toSubmissionListItem(s, { includeCreator: true }));

  return {
    data,
    pagination: buildPageMeta(total, page, perPage),
  };
};

// ============================================
// 4. PUT /admin/submissions/:id/review — ADMIN
// ============================================
const decideManualReview = async (submissionId, adminId, { decision, note }) => {
  if (!mongoose.Types.ObjectId.isValid(submissionId)) {
    throw new AppError('Submission not found', 'NOT_FOUND');
  }

  const submission = await Submission.findById(submissionId).populate('campaignId');
  if (!submission) {
    throw new AppError('Submission not found', 'NOT_FOUND');
  }

  const displayStatus = computeDisplayStatus(submission);
  if (displayStatus !== 'MANUAL_REVIEW') {
    throw new AppError('Submission is not in manual review', 'SUBMISSION_ALREADY_REVIEWED');
  }

  const now = new Date();

  // APPROVE
  if (decision === 'APPROVE') {
    const deadline = new Date(
      now.getTime() +
        (parseInt(process.env.SUBMISSION_REVIEW_DEADLINE_HOURS, 10) || 24) * 60 * 60 * 1000
    );

    const updated = await Submission.findOneAndUpdate(
      {
        _id: submission._id,
        status: 'UNDER_REVIEW',
        'adminReview.queuedAt': { $ne: null },
        'adminReview.decision': null,
      },
      {
        $set: {
          'adminReview.decision': 'APPROVE',
          'adminReview.decidedAt': now,
          'adminReview.reviewedAt': now,
          'adminReview.decidedBy': adminId,
          'adminReview.note': note || null,
          'advertiserReview.status': 'PENDING',
          reviewDeadlineAt: deadline,
        },
      },
      { new: true }
    );

    if (!updated) {
      throw new AppError('Submission is not in manual review', 'SUBMISSION_ALREADY_REVIEWED');
    }

    const campaign = submission.campaignId;
    if (campaign) {
      try {
        await notifyBrandNewSubmission(updated, campaign);
      } catch (err) {
        console.error('[submissionReview.service] notify brand failed:', err.message);
      }
    }

    return {
      id: updated._id,
      status: updated.status,
      displayStatus: 'AWAITING_ADVERTISER',
      reviewedAt: now,
    };
  }

  // REJECT
  const updated = await Submission.findOneAndUpdate(
    {
      _id: submission._id,
      status: 'UNDER_REVIEW',
      'adminReview.queuedAt': { $ne: null },
      'adminReview.decision': null,
    },
    {
      $set: {
        status: 'REJECTED',
        rejectedBy: 'ADMIN',
        reviewedAt: now,
        linkLocked: false,
        'adminReview.decision': 'REJECT',
        'adminReview.decidedAt': now,
        'adminReview.reviewedAt': now,
        'adminReview.decidedBy': adminId,
        'adminReview.note': note,
      },
    },
    { new: true }
  );

  if (!updated) {
    throw new AppError('Submission is not in manual review', 'SUBMISSION_ALREADY_REVIEWED');
  }

  try {
    await notifyCreatorRejected(updated, submission.campaignId, { note });
  } catch (err) {
    console.error('[submissionReview.service] notify rejected failed:', err.message);
  }

  return {
    id: updated._id,
    status: 'REJECTED',
    displayStatus: 'REJECTED',
    reviewedAt: now,
  };
};

// ============================================
// 5. autoApproveDueSubmissions
// ============================================
const autoApproveDueSubmissions = async () => {
  if (process.env.ENABLE_SUBMISSION_AUTO_APPROVE === 'false') {
    return { processed: 0, approved: 0 };
  }

  const now = new Date();

  const dueSubmissions = await Submission.find({
    status: 'UNDER_REVIEW',
    'advertiserReview.status': 'PENDING',
    reviewDeadlineAt: { $lte: now },
    $or: [
      { 'adminReview.queuedAt': null },
      { 'adminReview.decision': 'APPROVE' },
    ],
  })
    .populate('campaignId', 'advertiserId')
    .populate('creatorId', 'fullName email')
    .lean();

  let approved = 0;

  for (const s of dueSubmissions) {
    const updated = await Submission.findOneAndUpdate(
      {
        _id: s._id,
        status: 'UNDER_REVIEW',
        'advertiserReview.status': 'PENDING',
        reviewDeadlineAt: { $lte: now },
        $or: [
          { 'adminReview.queuedAt': null },
          { 'adminReview.decision': 'APPROVE' },
        ],
      },
      {
        $set: {
          status: 'APPROVED',
          approvedAt: now,
          reviewedAt: now,
          'advertiserReview.status': 'AUTO_APPROVED',
          'advertiserReview.reviewedAt': now,
        },
      },
      { new: true }
    );

    if (updated) {
      approved += 1;

      if (s.campaignId) {
        await Campaign.updateOne(
          { _id: s.campaignId._id },
          { $inc: { 'stats.totalApprovedVideos': 1 } }
        );
      }

      try {
        await notifyCreatorApproved(updated, s.campaignId, { auto: true });
      } catch (err) {
        console.error('[submissionReview.service] auto-approve notify failed:', err.message);
      }
    }
  }

  return { processed: dueSubmissions.length, approved };
};

module.exports = {
  getCampaignSubmissions,
  reviewSubmission,
  bulkApproveSubmissions,
  bulkReviewSubmissions,
  getManualReviewQueue,
  decideManualReview,
  autoApproveDueSubmissions,
  computeDisplayStatus,
  toSubmissionListItem,
  displayStatusToFilter,
};