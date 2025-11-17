import axios from 'axios';
import * as cheerio from 'cheerio';
import AirtableCookie from '../models/AirtableCookie.model.js';

class CookieManager {
  /**
   * Store cookies for a user
   */
  async storeCookies(userId = 'default', cookies, csrfToken = null, expiresInDays = 30, email = null) {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + expiresInDays);

    await AirtableCookie.findOneAndUpdate(
      { userId },
      {
        userId,
        email,
        cookies,
        csrfToken,
        expiresAt,
        isValid: true,
        lastValidated: new Date()
      },
      { upsert: true, new: true }
    );

    console.log(`✅ Cookies stored for user: ${userId}`);
  }

  /**
   * Get cookies for a user
   */
  async getCookies(userId = 'default') {
    const cookieDoc = await AirtableCookie.findOne({ userId });

    if (!cookieDoc) {
      return null;
    }

    // Check if cookies are expired
    if (new Date() > cookieDoc.expiresAt) {
      console.log(`❌ Cookies expired for user: ${userId}`);
      return null;
    }

    return {
      cookies: cookieDoc.cookies,
      csrfToken: cookieDoc.csrfToken,
      isValid: cookieDoc.isValid,
      email: cookieDoc.email
    };
  }

  /**
   * Validate cookies by making a test request
   */
  async validateCookies(userId = 'default', cookieString) {
    try {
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

      const response = await axios.get(url, { headers });


      const isValid = response.status === 200;

      // Update validation status
      await AirtableCookie.findOneAndUpdate(
        { userId },
        {
          isValid,
          lastValidated: new Date()
        }
      );

      return isValid;
    } catch (error) {
      console.error('Cookie validation failed:', error.message);

      // Mark as invalid
      await AirtableCookie.findOneAndUpdate(
        { userId },
        {
          isValid: false,
          lastValidated: new Date()
        }
      );

      return false;
    }
  }

  /**
   * Mark stored cookies as invalid and record a reason
   */
  async markCookiesInvalid(userId = 'default', reason = null) {
    try {
      await AirtableCookie.findOneAndUpdate(
        { userId },
        {
          isValid: false,
          invalidReason: typeof reason === 'string' ? reason : JSON.stringify(reason || {}),
          lastValidated: new Date()
        }
      );
      console.log(`Marked cookies invalid for user: ${userId}. Reason: ${reason}`);
    } catch (err) {
      console.error('Failed to mark cookies invalid for user', userId, err.message);
    }
  }

  /**
   * Login to Airtable and retrieve cookies
   */
  async loginAndGetCookies(email, password, mfaCode = null) {
    try {
      // Step 1: Get login page to get CSRF token
      const loginPageResponse = await axios.get('https://airtable.com/login', {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      });

      const $ = cheerio.load(loginPageResponse.data);
      const csrfToken = $('meta[name="csrf-token"]').attr('content');
      const cookies = loginPageResponse.headers['set-cookie']?.join('; ') || '';

      // Step 2: Submit login credentials
      const loginData = {
        email,
        password,
        _csrf: csrfToken
      };

      const loginResponse = await axios.post('https://airtable.com/v0.3/auth/login', loginData, {
        headers: {
          'Cookie': cookies,
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        },
        maxRedirects: 0,
        validateStatus: (status) => status < 400
      });

      let finalCookies = loginResponse.headers['set-cookie']?.join('; ') || cookies;

      // Step 3: If MFA is required and code is provided
      if (mfaCode && loginResponse.data?.requiresMfa) {
        const mfaResponse = await axios.post('https://airtable.com/v0.3/auth/mfa', {
          code: mfaCode,
          _csrf: csrfToken
        }, {
          headers: {
            'Cookie': finalCookies,
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        });

        finalCookies = mfaResponse.headers['set-cookie']?.join('; ') || finalCookies;
      }

      return {
        cookies: finalCookies,
        csrfToken
      };
    } catch (error) {
      console.error('Login failed:', error.message);
      throw new Error('Failed to login to Airtable: ' + error.message);
    }
  }

  /**
   * Extract cookies from browser format
   */
  parseBrowserCookies(browserCookieString) {
    // Handle both formats: "key=value; key2=value2" and array of cookie objects
    if (typeof browserCookieString === 'string') {
      return browserCookieString;
    }

    if (Array.isArray(browserCookieString)) {
      return browserCookieString.map(c => `${c.name}=${c.value}`).join('; ');
    }

    return '';
  }
}

export default new CookieManager();
