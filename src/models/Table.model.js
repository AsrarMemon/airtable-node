import mongoose from 'mongoose';

const tableSchema = new mongoose.Schema({
  tableId: { type: String, required: true, index: true },
  baseId: { type: String, required: true, index: true },
  name: { type: String },
  type: { type: String },
  // store the columns/fields schema
  fields: { type: mongoose.Schema.Types.Mixed },
  raw: { type: mongoose.Schema.Types.Mixed }
}, { timestamps: true });

tableSchema.index({ baseId: 1, tableId: 1 }, { unique: true });

export default mongoose.model('Table', tableSchema);
