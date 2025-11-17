import express from 'express';
import { 
  setCookies,
  loginAirtable,
  validateStoredCookies,
  fetchRevisionHistory,
  bulkFetchRevisionHistory,
  getRevisionHistory
} from '../controllers/scraping.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';

const router = express.Router();

// Public route: login (accepts email/password and optional mfaCode)
router.post('/login', loginAirtable);

// All routes below require authentication
router.use(requireAuth);

// Cookie management
router.post('/cookies', setCookies);
// Validate stored cookies for a specific user
router.get('/cookies/:userId/validate', validateStoredCookies);

// Revision history
router.get('/revision-history/:baseId/:tableId/:recordId', fetchRevisionHistory);
router.post('/revision-history/bulk', bulkFetchRevisionHistory);
router.get('/revision-history/record/:recordId', getRevisionHistory);

export default router;
