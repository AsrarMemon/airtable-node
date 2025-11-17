import axios from 'axios';
import cookieManager from '../services/cookieManager.js';
import revisionHistoryParser from '../services/revisionHistoryParser.js';
import RevisionHistory from '../models/RevisionHistory.model.js';
import Page from '../models/Page.model.js';
import { CookieJar } from "tough-cookie";
import { wrapper } from "axios-cookiejar-support";
import puppeteer from "puppeteer";
import { JSDOM } from "jsdom";
import { randomUUID } from 'crypto';

/**
 * Set cookies for scraping (with MFA support)
 */
export const setCookies = async (req, res) => {
  try {
    const { email, password, mfaCode, userId, cookies: manualCookies } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'userId is required' });
    }

    let cookies, csrfToken;

    // Option 1: Manual cookies from browser
    if (manualCookies) {
      cookies = cookieManager.parseBrowserCookies(manualCookies);
      csrfToken = null;
    }
    // Option 2: Login with credentials
    else if (email && password) {
      const loginResult = await cookieManager.loginAndGetCookies(email, password, mfaCode);
      cookies = loginResult.cookies;
      csrfToken = loginResult.csrfToken;
    }
    else {
      return res.status(400).json({
        error: 'Either provide cookies or email/password for login'
      });
    }

    // Validate cookies
    const isValid = await cookieManager.validateCookies(userId, cookies);

    if (!isValid) {
      return res.status(401).json({
        error: 'Invalid cookies',
        message: 'The provided cookies are not valid or have expired'
      });
    }

    // Store cookies
    await cookieManager.storeCookies(userId, cookies, csrfToken);

    res.json({
      success: true,
      message: 'Cookies stored successfully',
      isValid: true
    });
  } catch (error) {
    console.error('Set cookies error:', error);
    res.status(500).json({
      error: 'Failed to set cookies',
      message: error.message
    });
  }
};

/**
 * Validate existing cookies
 */
export const validateCookies = async (req, res) => {
  try {
    const { userId } = req.params;

    const cookieData = await cookieManager.getCookies(userId);

    if (!cookieData) {
      return res.json({
        isValid: false,
        message: 'No cookies found for this user'
      });
    }

    const isValid = await cookieManager.validateCookies(userId, cookieData.cookies);

    res.json({
      isValid,
      lastValidated: new Date()
    });
  } catch (error) {
    console.error('Validate cookies error:', error);
    res.status(500).json({
      error: 'Failed to validate cookies',
      message: error.message
    });
  }
};

/**
 * Fetch revision history for a single record
 */
export const fetchRevisionHistory = async (req, res) => {
  try {
    const { baseId, tableId, recordId } = req.params;
    const { userId } = req.query;

    if (!userId) {
      return res.status(400).json({ error: 'userId query parameter is required' });
    }

    // Get cookies
    const cookieData = await cookieManager.getCookies(userId);
    if (!cookieData || !cookieData.isValid) {
      return res.status(401).json({
        error: 'Invalid or missing cookies',
        message: 'Please set valid cookies first'
      });
    }

    // Fetch revision history from Airtable
    let revisionHtml;
    try {
      revisionHtml = await fetchAirtableRevisionHistory(
        baseId,
        tableId,
        recordId,
        cookieData.cookies,
        cookieData.csrfToken
      );
    } catch (err) {
      // If cookies expired or login expired, mark cookies invalid and inform client
      if (err.message?.includes('Cookies expired or invalid') || err.code === 'LOGIN_EXPIRED') {
        await cookieManager.markCookiesInvalid(userId, err.details || err.message);
        return res.status(401).json({ error: 'Cookies expired or invalid. Please re-login.' });
      }
      throw err;
    }

    // Parse HTML
    const changes = revisionHistoryParser.parseRevisionHistory(revisionHtml);

    // Store in database
    await RevisionHistory.findOneAndUpdate(
      { airtableRecordId: recordId },
      {
        airtableRecordId: recordId,
        baseId,
        tableId,
        changes,
        lastScraped: new Date()
      },
      { upsert: true, new: true }
    );

    res.json({
      recordId,
      changesFound: changes.length,
      changes
    });
  } catch (error) {
    console.error('Fetch revision history error:', error);
    res.status(500).json({
      error: 'Failed to fetch revision history',
      message: error.message
    });
  }
};

function parseDiffRowHtml(html) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;

  const columnDiv = doc.querySelector(".historicalCellContainer > div[columnId]");
  const columnName = columnDiv?.textContent?.trim() || null;

  // Determine column type
  const columnType = doc.querySelector(".historicalCellValue")?.getAttribute("data-columntype") ||
    doc.querySelector(".historicalCellValueContainer")?.getAttribute("columntypeifunchanged") || null;

  let oldValue = null;
  let newValue = null;

  if (columnType === "select") {
    // Handle select/choice fields
    // Look for added tokens (with green background indicator)
    const addedTokens = doc.querySelectorAll('.inline-block.relative.fit.align-middle');
    addedTokens.forEach(tokenContainer => {
      const indicator = tokenContainer.querySelector('.absolute.circle');
      if (indicator && indicator.style.backgroundColor.includes('green')) {
        const tokenText = tokenContainer.querySelector('.truncate-pre')?.textContent?.trim();
        if (tokenText) newValue = tokenText;
      }
    });

    // Look for removed tokens (with line-through decoration)
    const removedSpans = doc.querySelectorAll('span[style*="line-through"]');
    removedSpans.forEach(span => {
      const tokenText = span.querySelector('.truncate-pre')?.textContent?.trim();
      if (tokenText) oldValue = tokenText;
    });
  } else if (columnType === "foreignKey") {
    // Handle linked record fields
    const addedRecord = doc.querySelector('.foreignRecord.added');
    const removedRecord = doc.querySelector('.foreignRecord.removed');
    
    newValue = addedRecord?.textContent?.trim() || null;
    oldValue = removedRecord?.textContent?.trim() || null;
  } else {
    // Fallback to generic approach for other field types
    const oldValueSpan = doc.querySelector(".strikethrough");
    const newValueSpan = doc.querySelector(".colors-background-success");

    oldValue = oldValueSpan?.textContent?.trim() || null;
    newValue = newValueSpan?.textContent?.trim() || null;
  }

  return { columnName, columnType, oldValue, newValue };
}

function parseRowActivities(response) {
  const { orderedActivityAndCommentIds, rowActivityInfoById, rowActivityOrCommentUserObjById } = response.data;

  const parsedActivities = orderedActivityAndCommentIds.map((activityId) => {
    const activity = rowActivityInfoById[activityId];
    const user = rowActivityOrCommentUserObjById[activity.originatingUserId] || {};

    const { columnName, columnType, oldValue, newValue } = parseDiffRowHtml(activity.diffRowHtml);

    return {
      name: columnName,
      uuid: activityId,
      issueId: activityId, // assuming activityId as issueId; modify if different
      columnType,
      oldValue,
      newValue,
      createdDate: activity.createdTime,
      authoredBy: user.name || user.email || null
    };
  });

  return parsedActivities;
}



async function getRowActivitiesAndComments(appId, tableId, recordId, cookieString, userId = null) {
  // Airtable internal API to fetch row activities/comments
  // userId is optional but used to mark cookies invalid if login expired
  const url = `https://airtable.com/v0.3/row/${recordId}/readRowActivitiesAndComments`;

  const params = {
    stringifiedObjectParams: JSON.stringify({
      limit: 10,
      offsetV2: null,
      shouldReturnDeserializedActivityItems: true,
      shouldIncludeRowActivityOrCommentUserObjById: true
    }),
    requestId: "req" + Math.random().toString(36).substring(2, 12),
    secretSocketId: "sock" + Math.random().toString(36).substring(2, 12)
  };

  const headers = {
    "authority": "airtable.com",
    "accept": "application/json, text/javascript, */*; q=0.01",
    "accept-encoding": "gzip, deflate, br, zstd",
    "accept-language": "en-GB,en-US;q=0.9,en;q=0.8",
    // Use a sane, correct referer that matches the base/table/record
    "referer": `https://airtable.com/${appId}/${tableId}/${recordId}?blocks=show`,
    "sec-ch-ua": `"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"`,
    "x-time-zone": "Asia/Calcutta",
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": `"Windows"`,
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
    // Provide correct application (base) id header; avoid hard-coding
    "x-airtable-application-id": appId,
    "x-airtable-inter-service-client": "webClient",
    "x-requested-with": "XMLHttpRequest",
    "x-user-locale": "en",
    "cookie": cookieString    // <--- IMPORTANT
  };

  try {
    const response = await axios.get(url, {
      params,
      headers,
    });
    return response.data;

  } catch (err) {
    const respData = err.response?.data;
    console.error("Error retrieving row activities:", respData || err.message);

    // If login expired / invalid user, mark cookies invalid for this user (if provided)
    const isAuthExpired = respData?.error?.message?.includes('Login expired') ||
      respData?.errorType === 'auth' || respData?.errorMessage === 'invalid user';

    if (isAuthExpired && userId) {
      try {
        await cookieManager.markCookiesInvalid(userId, respData || 'Login expired');
      } catch (markErr) {
        console.error('Failed to mark cookies invalid after auth error:', markErr.message);
      }

      const e = new Error('LOGIN_EXPIRED: The Airtable login has expired. Please re-login.');
      e.code = 'LOGIN_EXPIRED';
      e.details = respData;
      throw e;
    }

    // Detect Airtable permission errors and throw a clearer error
    if (respData?.error?.type === 'INVALID_PERMISSIONS') {
      const e = new Error('INVALID_PERMISSIONS: The logged-in Airtable user does not have access to this base/table/record.');
      e.code = 'INVALID_PERMISSIONS';
      e.details = respData;
      throw e;
    }

    throw err;
  }
}

/**
 * Fetches user properties from Airtable
 * @param {string} cookieString - All required cookies as a single string
 * @returns {Promise<Object>} - API response JSON
 */
async function getUserProperties(cookieString) {
  const url = "https://airtable.com/v0.3/getUserProperties";

  const headers = {
    "accept": "*/*",
    "accept-language": "en-US,en;q=0.9,gu;q=0.8,hi;q=0.7",
    "referer": "https://airtable.com/",
    "sec-ch-ua": `"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"`,
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": `"Windows"`,
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    "x-airtable-inter-service-client": "webClient",
    "x-airtable-inter-service-client-code-version": "872366e8c3fa9646eef2c3d91a70d7a881826ca2",
    "x-airtable-page-load-id": "pglNJnQvKYpp59b8h",
    "x-requested-with": "XMLHttpRequest",
    "x-user-locale": "en",
    "cookie": cookieString
  };

  try {
    const response = await axios.get(url, { headers });
    return response.data;
  } catch (err) {
    console.error("Error fetching user properties:", err.response?.data || err.message);
    throw err;
  }
}
/**
 * Login to Airtable with email and password (with MFA support)
 * POST /api/scraping/login
 * Body: { email, password, mfaCode (optional) }
 */
export const loginAirtable = async (req, res) => {
  try {
    const { email, password, mfaCode } = req.body;

    // Validate required fields
    if (!email || !password) {
      return res.status(400).json({
        error: 'Missing required fields',
        message: 'email and password are required'
      });
    }

    const browser = await puppeteer.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    });

    const page = await browser.newPage();

    try {
      await page.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36");
      await page.setViewport({ width: 1280, height: 800 });
      await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });

      await page.goto("https://airtable.com/login", { waitUntil: "domcontentloaded", timeout: 30000 });

      // Step 1: Enter email
      await page.waitForSelector('input[name="email"]', { visible: true, timeout: 5000 });
      await page.type('input[name="email"]', email);
      await page.click('button[type="submit"]');

      // Step 2: Enter password
      await page.waitForSelector('input[name="password"]', { visible: true, timeout: 5000 });
      await page.type('input[name="password"]', password);
      await page.click('button[type="submit"]');

      // Step 3: Check for MFA requirement
      try {
        await page.waitForSelector('input[name="otp"]', { visible: true, timeout: 3000 });

        // MFA is required
        if (!mfaCode) {
          await browser.close();
          return res.status(200).json({
            status: "MFA_REQUIRED",
            message: 'MFA code is required to complete login',
            mfaRequired: true,
            
          });
        }

        // MFA code provided, enter it
        await page.type('input[name="otp"]', mfaCode);
        await page.click('button[type="submit"]');
        await page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 10000 });
      } catch (_) {
        // No MFA required, continue
      }

  // Step 4: Extract cookies
      const browserCookies = await page.cookies();
      const cookieString = browserCookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ');

  // Step 5: Generate a server userId and store cookies for that user
      const userId = randomUUID();
      await cookieManager.storeCookies(userId, cookieString, null, 30, email);

      await browser.close();

      return res.status(200).json({
        status: "SUCCESS",
        message: 'Login successful and cookies stored',
        cookiesStored: true,
        userId,
        email
      });

    } catch (error) {
      await browser.close();
      throw error;
    }

  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({
      error: 'Login failed',
      message: error.message
    });
  }
};

/**
 * Validate stored cookies for a user
 * GET /api/scraping/cookies/:userId/validate
 */
export const validateStoredCookies = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!userId) {
      return res.status(400).json({ error: 'Missing userId parameter' });
    }
    // Get cookies from database for this user
  const cookieData = await cookieManager.getCookies(userId);

    if (!cookieData) {
      return res.status(200).json({
        isValid: false,
        message: 'No cookies found for this user',
        userId
      });
    }

    // Validate cookies with Airtable
    const isValid = await cookieManager.validateCookies(userId, cookieData.cookies);

    res.status(200).json({
      isValid,
      message: isValid ? 'Cookies are valid' : 'Cookies are invalid or expired',
      userId,
      email: cookieData.email || null,
      lastValidated: new Date()
    });

  } catch (error) {
    console.error('Cookie validation error:', error);
    res.status(500).json({
      error: 'Cookie validation failed',
      message: error.message
    });
  }
};

export async function loginAirtableHelper({ email, password, mfaCode }) {
  const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });
  const page = await browser.newPage();

  try {
    await page.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36");
    await page.setViewport({ width: 1280, height: 800 });
    await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });

    await page.goto("https://airtable.com/login", { waitUntil: "domcontentloaded", timeout: 30000 });

    // Login
    await page.waitForSelector('input[name="email"]', { visible: true, timeout: 3000 });
    await page.type('input[name="email"]', email);
    await page.click('button[type="submit"]');

    await page.waitForSelector('input[name="password"]', { visible: true, timeout: 3000 });
    await page.type('input[name="password"]', password);
    await page.click('button[type="submit"]');

    // Optional MFA
    try {
      await page.waitForSelector('input[name="otp"]', { visible: true, timeout: 2000 });
      if (!mfaCode) {
        await browser.close();
        return { status: "MFA_REQUIRED" };
      }
      await page.type('input[name="otp"]', mfaCode);
      await page.click('button[type="submit"]');
      await page.waitForNavigation({ waitUntil: "domcontentloaded" });
    } catch (_) { }

    const cookies = await page.cookies();
    await browser.close();
    return { status: "SUCCESS", cookies };

  } catch (err) {
    await browser.close();
    return { status: "ERROR", error: err.message };
  }
}


// loginAirtable({ email: "asrar.memon.iht@gmail.com", password: "Asrar@1994" }).then((response) => {
//   console.log("Login Response:", response);
//   getUserProperties(
//     response.cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ')
//   ).then((data) => {
//     console.log("User Properties Response:", data);
//   })
//   // getRowActivitiesAndComments(
//   //   "recjfU28eIvoIr7zl",
//   //   response.cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ')
//   // ).then((data) => {
//   //   const responseData = parseRowActivities(data);
//   //   console.log(responseData);
//   //   // console.log("Row Activities Response:", data);
//   // })
// })

// const data = await getRowActivitiesAndComments(
//         "recjfU28eIvoIr7zl",
//         "brw=brwb3k3BtxBXHdDl5; _gcl_au=1.1.1439673179.1763210942; mf_user=36798f1801553dce4fd2fd861f26a0c3|; _ga=GA1.1.1423673688.1763210944; _uetsid=778062a0c22111f0a01a696784f86793; _uetvid=77809430c22111f0907ad9661fef5adc; __q_state_bhFVoN1cyFKKDaNW=eyJ1dWlkIjoiMmY1ZjUzMjMtZTQ2Yy00MDZkLThmNjYtZjlhMTM2MzRlMjU1IiwiY29va2llRG9tYWluIjoiYWlydGFibGUuY29tIn0=; _clck=1u9tbgl%5E2%5Eg11%5E0%5E2145; _clsk=2v972l%5E1763210945713%5E1%5E1%5El.clarity.ms%2Fcollect; _ga_VJY8J9RFZM=GS2.1.s1763210942$o1$g0$t1763210945$j60$l0$h0; mf_6abb760b-e6e0-4126-a37a-44ec3944d6d2=ea4bd601667e1998288330fea6b42aa6|11150226d3561fcb0c3e0995196653fc0721e0b6.47.1763210942931$11150602c1997d189647bf49bc1d4bf685558cb7.-5185932799.1763210946005|1763210945987||1||||0|19.04|33.08047|0|; pxcts=797e3dd1-c221-11f0-97aa-c727344a912f; _pxvid=797e3549-c221-11f0-97aa-627f8472b744; localePref=auto; _fbp=fb.1.1763210976171.361656672703774750; AWSALBAPP-0=_remove_; AWSALBAPP-1=_remove_; AWSALBAPP-2=_remove_; AWSALBAPP-3=_remove_; __stripe_mid=e772385f-28d0-4f84-afba-9ad93410fb0db04093; _mkto_trk=id:458-JHQ-131&token:_mch-airtable.com-6141723890aec655e84b0fd62fc73dab; __Host-airtable-session=eyJzZXNzaW9uSWQiOiJzZXNyS2lTSkVpbTRocXhIeiIsImNzcmZTZWNyZXQiOiJoN3ZNQW9CN2VwX1ZBUHB2bWdIUnFvYmwiLCJoaWdoU2VjdXJpdHlNb2RlRW5hYmxlZFRpbWUiOjE3NjMyMTA5NzQxMDcsInVzZXJJZCI6InVzcmIyQ3ZoSXZOSlVnYURXIiwibG9nZ2VkSW5UaW1lIjoiMjAyNS0xMS0xNVQxMjo0OTozNC4xMzZaIn0=; __Host-airtable-session.sig=y_pZXjPrG9zL1_WYgGQjrcRLmDCZGsEZuAAcrksGvTE; login-status-p=eyJhbGciOiJFUzI1NiJ9.dXNyYjJDdmhJdk5KVWdhRFc.Pdsx0z0dcOGN6fQRQwIVaPL_UyZtlEbfUl2S57AdZyjgvAAxmK5ypxfXwHUTOlpm3k1SBwT04NBKIVfVPJn4ow; OptanonConsent=isGpcEnabled=0&datestamp=Sat+Nov+15+2025+22%3A35%3A50+GMT%2B0530+(India+Standard+Time)&version=202407.1.0&browserGpcFlag=0&isIABGlobal=false&hosts=&consentId=921c08f1-f720-4448-b231-9e816f606984&interactionCount=1&isAnonUser=1&landingPath=NotLandingPage&groups=C0001%3A1%2CC0004%3A1%2CC0002%3A1%2CC0007%3A1%2CC0003%3A1&AwaitingReconsent=false; brwConsent=opt-in; __stripe_sid=51e4294e-0aa0-4fb7-9ecc-52e4757ff6d7007ffa; mv=eyJzdGFydFRpbWUiOiIyMDI1LTExLTE1VDE4OjE0OjQ2LjQ1MloiLCJsb2NhdGlvbiI6Imh0dHBzOi8vYWlydGFibGUuY29tL2FwcEdkUmZ2SUVPQ29iaW5UPyIsImludGVybmFsVHJhY2VJZCI6InRyYzhxaVZybWxKa3NwVUN6In0=; AWSALBTG=aZmE6WFuBMSqWxErJBmJoQanyXlv+tJcud58+wBzk+OzENLb1Vr4EJmLNxvLH/47gQgRlc8LUwzIPAkd7z7D0us7S0GlJ2lIsCPkGKH6FEWrwwsNEYZEqOCwDSrflBMuAbMpf4L8rUf0YpDefSgwvN48Cm3S72KCJzbvsAUkeg3qs5GjK0Y=; AWSALBTGCORS=aZmE6WFuBMSqWxErJBmJoQanyXlv+tJcud58+wBzk+OzENLb1Vr4EJmLNxvLH/47gQgRlc8LUwzIPAkd7z7D0us7S0GlJ2lIsCPkGKH6FEWrwwsNEYZEqOCwDSrflBMuAbMpf4L8rUf0YpDefSgwvN48Cm3S72KCJzbvsAUkeg3qs5GjK0Y=; mbpg=2026-11-15T18:15:04.058Zusrb2CvhIvNJUgaDWpro; mbpg.sig=n1xOsHiC2nzAggHfy_QeiRT_mhVriyuUM3KDpBwDivE"
//     );

//     console.log("Response:", data);


/**
 * Bulk fetch revision history for multiple records
 */
export const bulkFetchRevisionHistory = async (req, res) => {
  try {
    const { baseId, tableId, userId, limit = 200 } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'userId is required' });
    }

    // Get cookies
    const cookieData = await cookieManager.getCookies(userId);
    if (!cookieData || !cookieData.isValid) {
      return res.status(401).json({
        error: 'Invalid or missing cookies',
        message: 'Please set valid cookies first'
      });
    }

    // Get all pages/records
    const pages = await Page.find({ baseId, tableId }).limit(parseInt(limit));

    console.log(`📊 Starting bulk fetch for ${pages.length} records...`);

    const results = {
      total: pages.length,
      processed: 0,
      successful: 0,
      failed: 0,
      errors: []
    };

    // Process in batches to avoid overwhelming the server
    const batchSize = 10;
    for (let i = 0; i < pages.length; i += batchSize) {
      const batch = pages.slice(i, i + batchSize);

      await Promise.all(batch.map(async (page) => {
        try {
          // Fetch revision history
          const revisionHtml = await getRowActivitiesAndComments(
            baseId,
            tableId,
            page.airtableId,
            cookieData.cookies,
            userId
          );
          console.log("🚀 ~ bulkFetchRevisionHistory ~ revisionHtml:", revisionHtml)

          // Parse changes
          const changes = parseRowActivities(revisionHtml);
          console.log("🚀 ~ bulkFetchRevisionHistory ~ changes:", changes)

          // Store in database
          await RevisionHistory.findOneAndUpdate(
            { airtableRecordId: page.airtableId },
            {
              airtableRecordId: page.airtableId,
              baseId,
              tableId,
              changes,
              lastScraped: new Date()
            },
            { upsert: true, new: true }
          );

          results.successful++;
        } catch (error) {
          console.error(`Error processing record ${page.airtableId}:`, error.message);
          results.failed++;
          results.errors.push({
            recordId: page.airtableId,
            error: error.message
          });
        } finally {
          results.processed++;
        }
      }));

      // Add small delay between batches
      if (i + batchSize < pages.length) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }

      console.log(`✅ Processed ${results.processed}/${pages.length} records...`);
    }

    res.json({
      message: 'Bulk fetch completed',
      results
    });
  } catch (error) {
    console.error('Bulk fetch error:', error);
    res.status(500).json({
      error: 'Bulk fetch failed',
      message: error.message
    });
  }
};

/**
 * Get stored revision history
 */
export const getRevisionHistory = async (req, res) => {
  try {
    const { recordId } = req.params;

    const history = await RevisionHistory.findOne({ airtableRecordId: recordId });

    if (!history) {
      return res.status(404).json({
        error: 'Revision history not found',
        message: 'No revision history found for this record'
      });
    }

    res.json(history);
  } catch (error) {
    console.error('Get revision history error:', error);
    res.status(500).json({
      error: 'Failed to get revision history',
      message: error.message
    });
  }
};

/**
 * Helper function to fetch revision history from Airtable
 */
async function fetchAirtableRevisionHistory(baseId, tableId, recordId, cookies, csrfToken) {
  try {
    const url = `https://airtable.com/${baseId}/${tableId}/${recordId}/readRowActivitiesAndComments`;

    const response = await axios.get(url, {
      headers: {
        'Cookie': cookies,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'X-CSRF-Token': csrfToken || '',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      timeout: 30000
    });

    if (response.status !== 200) {
      throw new Error(`Failed to fetch revision history: ${response.status}`);
    }

    return response.data;
  } catch (error) {
    if (error.response?.status === 401 || error.response?.status === 403) {
      throw new Error('Cookies expired or invalid. Please refresh cookies.');
    }
    throw error;
  }
}
