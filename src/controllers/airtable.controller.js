import axios from 'axios';
import { airtableConfig } from '../config/airtable.config.js';
import Page from '../models/Page.model.js';
import Base from '../models/Base.model.js';
import Table from '../models/Table.model.js';
import User from '../models/User.model.js';
import Organization from '../models/Organization.model.js';
import pageStore from '../services/pageStore.js';

const makeAirtableRequest = async (accessToken, endpoint) => {
  const response = await axios.get(`${airtableConfig.apiBaseUrl}${endpoint}`, {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    }
  });
  return response.data;
};

// Get all bases (projects)
export const getBases = async (req, res) => {
  try {
    const data = await makeAirtableRequest(req.accessToken, '/meta/bases');

    // Persist bases into DB
    try {
      const bases = Array.isArray(data) ? data : (data.bases || []);
      if (bases.length > 0) {
        const ops = bases.map(b => ({
          updateOne: {
            filter: { baseId: b.id || b.baseId },
            update: { $set: { baseId: b.id || b.baseId, name: b.name || b.title || null, description: b.description || null, meta: b } },
            upsert: true
          }
        }));
        await Base.bulkWrite(ops);
      }
    } catch (err) {
      console.error('Failed to persist bases:', err.message || err);
    }

    res.json(data);
  } catch (error) {
    console.error('Get bases error:', error);
    res.status(error.response?.status || 500).json({
      error: 'Failed to fetch bases',
      message: error.response?.data?.error?.message || error.message
    });
  }
};

// Get tables for a specific base
export const getTables = async (req, res) => {
  try {
    const { baseId } = req.params;
    const data = await makeAirtableRequest(req.accessToken, `/meta/bases/${baseId}/tables`);

    // Persist tables into DB
    try {
      const tables = Array.isArray(data) ? data : (data.tables || []);
      if (tables.length > 0) {
        const ops = tables.map(t => ({
          updateOne: {
            filter: { baseId, tableId: t.id || t.tableId },
            update: { $set: { baseId, tableId: t.id || t.tableId, name: t.name || t.title || null, type: t.type || null, fields: t.fields || null, raw: t } },
            upsert: true
          }
        }));
        await Table.bulkWrite(ops);
      }
    } catch (err) {
      console.error('Failed to persist tables:', err.message || err);
    }

    res.json(data);
  } catch (error) {
    console.error('Get tables error:', error);
    res.status(error.response?.status || 500).json({
      error: 'Failed to fetch tables',
      message: error.response?.data?.error?.message || error.message
    });
  }
};

// Get records (tickets/pages) from a table with pagination
export const getRecords = async (req, res) => {
  try {
    const { baseId, tableId } = req.params;
    const { offset, pageSize = 100 } = req.query;
    
    let endpoint = `/${baseId}/${tableId}?pageSize=${pageSize}`;
    if (offset) {
      endpoint += `&offset=${offset}`;
    }

    let data;
    try {
      data = await makeAirtableRequest(req.accessToken, endpoint);
    } catch (firstErr) {
      // continue to fallback below
      data = null;
    }

    // If no records returned, try fallback: resolve table name from metadata and request by name
    if ((!data || !Array.isArray(data.records) || data.records.length === 0)) {
      try {
        const tablesMeta = await makeAirtableRequest(req.accessToken, `/meta/bases/${baseId}/tables`);
        const tablesList = Array.isArray(tablesMeta) ? tablesMeta : (tablesMeta.tables || []);
        const found = tablesList.find(t => (t.id === tableId || t.tableId === tableId));
        const tableName = found?.name;
        if (tableName) {
          const nameEndpoint = `/${baseId}/${encodeURIComponent(tableName)}?pageSize=${pageSize}` + (offset ? `&offset=${offset}` : '');
          try {
            data = await makeAirtableRequest(req.accessToken, nameEndpoint);
          } catch (secondErr) {
            // leave data as null — will be handled below
            console.error('Fallback by table name failed:', secondErr?.response?.data || secondErr.message || secondErr);
          }
        }
      } catch (metaErr) {
        console.error('Failed to fetch tables metadata for fallback:', metaErr?.response?.data || metaErr.message || metaErr);
      }
    }
    
  // Store records in MongoDB per table collection
  if (data && data.records && data.records.length > 0) {
      const pages = data.records.map(record => ({
        airtableId: record.id,
        baseId,
        tableId,
        fields: record.fields,
        createdTime: record.createdTime
      }));

      try {
        await pageStore.upsertPages(baseId, tableId, pages);
      } catch (err) {
        console.error('Failed to upsert pages into per-table collection:', err);
        // fallback to shared Page collection to avoid data loss
        const bulkOps = pages.map(page => ({
          updateOne: {
            filter: { airtableId: page.airtableId },
            update: { $set: page },
            upsert: true
          }
        }));
        await Page.bulkWrite(bulkOps);
      }
    }
    
    res.json({
      records: data?.records || [],
      offset: data?.offset,
      hasMore: !!data?.offset
    });
  } catch (error) {
    console.error('Get records error:', error);
    res.status(error.response?.status || 500).json({
      error: 'Failed to fetch records',
      message: error.response?.data?.error?.message || error.message
    });
  }
};

// Get users
export const getUsers = async (req, res) => {
  try {
    // Call the /Users endpoint as requested (some Airtable deployments expose this)
    // If your Airtable instance exposes /Users under the v0 API, this will return it.
    // Otherwise, the upstream API may respond with 404 — handle that gracefully.
    const data = await makeAirtableRequest(req.accessToken, '/Users');

    // Persist users if present
    try {
      const users = Array.isArray(data) ? data : (data.users || []);
      if (users.length > 0) {
        const ops = users.map(u => ({
          updateOne: {
            filter: { userId: u.id || u.userId },
            update: { $set: { userId: u.id || u.userId, name: u.name || u.fullName || null, email: u.email || u.primaryEmail || null, role: u.role || null, raw: u } },
            upsert: true
          }
        }));
        await User.bulkWrite(ops);
      }
    } catch (err) {
      console.error('Failed to persist users:', err.message || err);
    }

    res.json(data);
  } catch (error) {
    console.error('Get users error:', error);
    res.status(error.response?.status || 500).json({
      error: 'Failed to fetch users',
      message: error.response?.data?.error?.message || error.message
    });
  }
};

// List all enterprise accounts (organizations) accessible by the token
export const getEnterprises = async (req, res) => {
  try {
    const data = await makeAirtableRequest(req.accessToken, '/meta/enterpriseAccounts');

    const orgs = Array.isArray(data) ? data : (data.enterpriseAccounts || data.accounts || []);

    // Persist organizations
    try {
      if (orgs.length > 0) {
        const ops = orgs.map(o => ({
          updateOne: {
            filter: { orgId: o.id || o.enterpriseAccountId },
            update: { $set: { orgId: o.id || o.enterpriseAccountId, name: o.name || o.title || null, raw: o } },
            upsert: true
          }
        }));
        await Organization.bulkWrite(ops);
      }
    } catch (err) {
      console.error('Failed to persist organizations:', err?.message || err);
    }

    res.json({ organizations: orgs });
  } catch (error) {
    console.error('Get enterprises error:', error);
    res.status(error.response?.status || 500).json({
      error: 'Failed to fetch enterprise accounts',
      message: error.response?.data?.error?.message || error.message
    });
  }
};

// Get organization users via enterprise account
export const getOrgUsers = async (req, res) => {
  try {
    const { enterpriseAccountId } = req.params;
    if (!enterpriseAccountId) {
      return res.status(400).json({ error: 'Missing enterpriseAccountId parameter' });
    }

    // Call the Airtable enterprise users endpoint
    const data = await makeAirtableRequest(req.accessToken, `/meta/enterpriseAccounts/${enterpriseAccountId}/users`);

    // Normalize users array (some responses may wrap users)
    const users = Array.isArray(data) ? data : (data.users || []);

    // Optional query filtering by id or email
    const { id, email } = req.query;
    let filtered = users;
    if (id) filtered = filtered.filter(u => (u.id === id || u.userId === id));
    if (email) filtered = filtered.filter(u => (String(u.email || u.primaryEmail || u.primary_email || '').toLowerCase() === String(email).toLowerCase()));

    // Persist users if present
    try {
      if (filtered.length > 0) {
        const ops = filtered.map(u => ({
          updateOne: {
            filter: { userId: u.id || u.userId },
            update: { $set: { userId: u.id || u.userId, name: u.name || u.fullName || null, email: u.email || u.primaryEmail || null, role: u.role || null, raw: u } },
            upsert: true
          }
        }));
        await User.bulkWrite(ops);
      }
    } catch (err) {
      console.error('Failed to persist enterprise users:', err?.message || err);
    }

    res.json({ users: filtered });
  } catch (error) {
    console.error('Get org users error:', error);
    res.status(error.response?.status || 500).json({
      error: 'Failed to fetch enterprise users',
      message: error.response?.data?.error?.message || error.message
    });
  }
};

// Sync all data from Airtable with pagination
export const syncAllData = async (req, res) => {
  try {
    const { baseId, tableId } = req.body;
    
    if (!baseId || !tableId) {
      return res.status(400).json({
        error: 'Missing parameters',
        message: 'baseId and tableId are required'
      });
    }
    
    let allRecords = [];
    let offset = null;
    let hasMore = true;
    
    // Fetch all pages with pagination
    while (hasMore) {
      let endpoint = `/${baseId}/${tableId}?pageSize=100`;
      if (offset) {
        endpoint += `&offset=${offset}`;
      }
      
      let data;
      try {
        data = await makeAirtableRequest(req.accessToken, endpoint);
      } catch (firstErr) {
        data = null;
      }

      // Fallback to table name if needed
      if ((!data || !Array.isArray(data.records) || data.records.length === 0)) {
        try {
          const tablesMeta = await makeAirtableRequest(req.accessToken, `/meta/bases/${baseId}/tables`);
          const tablesList = Array.isArray(tablesMeta) ? tablesMeta : (tablesMeta.tables || []);
          const found = tablesList.find(t => (t.id === tableId || t.tableId === tableId));
          const tableName = found?.name;
          if (tableName) {
            const nameEndpoint = `/${baseId}/${encodeURIComponent(tableName)}?pageSize=100` + (offset ? `&offset=${offset}` : '');
            try {
              data = await makeAirtableRequest(req.accessToken, nameEndpoint);
            } catch (secondErr) {
              console.error('Fallback by table name failed during sync:', secondErr?.response?.data || secondErr.message || secondErr);
            }
          }
        } catch (metaErr) {
          console.error('Failed to fetch tables metadata for fallback (sync):', metaErr?.response?.data || metaErr.message || metaErr);
        }
      }
      
      if (!data) {
        // cannot proceed further if we couldn't fetch data for this table
        throw new Error('Failed to fetch records for table using both id and name fallbacks');
      }
      
      if (data.records && data.records.length > 0) {
        allRecords = allRecords.concat(data.records);
      }
      
      offset = data.offset;
      hasMore = !!offset;
    }
    
    // Store all records in MongoDB per-table collection
    if (allRecords.length > 0) {
      const pages = allRecords.map(record => ({
        airtableId: record.id,
        baseId,
        tableId,
        fields: record.fields,
        createdTime: record.createdTime
      }));

      try {
        await pageStore.upsertPages(baseId, tableId, pages);
      } catch (err) {
        console.error('Failed to upsert pages into per-table collection (sync):', err);
        // fallback to shared Page collection
        const bulkOps = pages.map(page => ({
          updateOne: {
            filter: { airtableId: page.airtableId },
            update: { $set: page },
            upsert: true
          }
        }));
        await Page.bulkWrite(bulkOps);
      }
    }
    
    res.json({
      message: 'Sync completed successfully',
      totalRecords: allRecords.length,
      baseId,
      tableId
    });
  } catch (error) {
    console.error('Sync error:', error);
    res.status(error.response?.status || 500).json({
      error: 'Sync failed',
      message: error.response?.data?.error?.message || error.message
    });
  }
};
