import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true, index: true },
  name: { type: String },
  email: { type: String, index: true },
  role: { type: String },
  // store raw user object for compatibility
  raw: { type: mongoose.Schema.Types.Mixed }
}, { timestamps: true });

userSchema.index({ userId: 1 });

export default mongoose.model('User', userSchema);
