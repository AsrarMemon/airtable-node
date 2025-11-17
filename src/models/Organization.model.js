import mongoose from 'mongoose';

const organizationSchema = new mongoose.Schema({
  orgId: { type: String, required: true, unique: true, index: true },
  name: { type: String },
  raw: { type: mongoose.Schema.Types.Mixed }
}, { timestamps: true });

organizationSchema.index({ orgId: 1 });

export default mongoose.model('Organization', organizationSchema);
