import mongoose from 'mongoose';

const airtableCookieSchema = new mongoose.Schema({
  userId: {
    type: String,
    required: true,
    unique: true
  },
  email: {
    type: String,
    index: true
  },
  cookies: {
    type: String,
    required: true
  },
  csrfToken: {
    type: String
  },
  expiresAt: {
    type: Date,
    required: true
  },
  isValid: {
    type: Boolean,
    default: true
  },
  invalidReason: {
    type: String,
    default: null
  },
  lastValidated: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true
});

export default mongoose.model('AirtableCookie', airtableCookieSchema);
