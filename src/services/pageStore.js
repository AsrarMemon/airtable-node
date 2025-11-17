import Page from '../models/Page.model.js';

/**
 * Bulk upsert pages into the shared Page collection
 * @param {string} baseId
 * @param {string} tableId
 * @param {Array<Object>} pages - array of { airtableId, baseId, tableId, fields, createdTime }
 */
export async function upsertPages(baseId, tableId, pages) {
  if (!Array.isArray(pages) || pages.length === 0) return 0;

  const bulkOps = pages.map(page => ({
    updateOne: {
      filter: { airtableId: page.airtableId },
      update: { $set: page },
      upsert: true
    }
  }));

  const result = await Page.bulkWrite(bulkOps);
  return (result.upsertedCount || 0) + (result.modifiedCount || 0);
}

export default { upsertPages };
