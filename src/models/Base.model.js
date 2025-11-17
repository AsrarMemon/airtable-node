import mongoose from 'mongoose';

const baseSchema = new mongoose.Schema({
  baseId: { type: String, required: true, unique: true, index: true },
  name: { type: String },
  description: { type: String },
  // store the raw metadata returned by Airtable for future use
  meta: { type: mongoose.Schema.Types.Mixed },
}, { timestamps: true });

baseSchema.index({ baseId: 1 });

export default mongoose.model('Base', baseSchema);
