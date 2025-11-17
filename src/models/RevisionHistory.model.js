import mongoose from 'mongoose';

const revisionHistorySchema = new mongoose.Schema({
  airtableRecordId: {
    type: String,
    required: true,
    index: true
  },
  baseId: {
    type: String,
    required: true
  },
  tableId: {
    type: String,
    required: true
  },
  changes: [{
    // Backwards-compatible fields
    timestamp: {
      type: Date,
      required: true
    },
    user: {
      type: String
    },
    changeType: {
      type: String,
      enum: ['assignee', 'status', 'other']
    },
    field: {
      type: String
    },
    oldValue: {
      type: String
    },
    newValue: {
      type: String
    },
    rawHtml: {
      type: String
    },
    // New richer fields (store full parsed activity)
    authoredBy: { type: String },
    columnType: { type: String },
    createdDate: { type: Date },
    issueId: { type: String, index: true },
    name: { type: String },
    uuid: { type: String, index: true }
  }],
  lastScraped: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true
});

// Compound index for efficient queries
revisionHistorySchema.index({ baseId: 1, tableId: 1 });
revisionHistorySchema.index({ airtableRecordId: 1, 'changes.timestamp': -1 });

export default mongoose.model('RevisionHistory', revisionHistorySchema);
