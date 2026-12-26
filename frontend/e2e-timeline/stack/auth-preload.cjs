// Loaded into the backend with `node -r` for E2E only. Replaces Supabase Auth's
// token verification; everything else in the API is the real application code.
const path = require('path');
const { supabaseAdmin } = require(path.resolve(__dirname, '../../../backend/src/config/supabase'));

supabaseAdmin.auth.getUser = async (token) => {
  try {
    const { sub, email } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    return { data: { user: { id: sub, email, user_metadata: {} } }, error: null };
  } catch {
    return { data: { user: null }, error: { status: 401, message: 'bad token' } };
  }
};
