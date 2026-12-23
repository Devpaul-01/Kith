import{api}from'@/lib/axios';import type{FileInfo,User,UserContact}from'@/types/models';
export type PushTestResult =
  | { ok: true; platform: string }
  | { ok: false; stage: 'server_config' | 'preference' | 'registration' | 'fcm'; code: string; message: string };
// Loaded lazily: pushDevice imports this module, and most sign-outs have no push to release.
const releasePushToken = () => import('@/services/pushDevice').then(m => m.releaseForLogout()).catch(() => undefined);
export const authService={
  signup:(p:{email:string;password:string;full_name:string;country_of_residence:string})=>api.post('/v1/auth/signup',p).then(r=>r.data),
  login:(p:{email:string;password:string})=>api.post('/v1/auth/login',p).then(r=>r.data),
  refreshToken:(t:string)=>api.post('/v1/auth/refresh',{refresh_token:t}).then(r=>r.data),
  
// Detach this device's push token first, while the session is still valid, so
  // the next person to sign in on a shared browser can't receive this account's
  // notifications. Best effort and time-bounded: it must never block sign-out.
  logout: async () => { await releasePushToken(); return api.post('/v1/auth/logout').then(r => r.data); },
  logoutAllDevices: async () => { await releasePushToken(); return api.post('/v1/auth/logout-all-devices').then(r => r.data); },
  forgotPassword:(email:string)=>api.post('/v1/auth/forgot-password',{email}).then(r=>r.data),
  resendVerification:(email:string)=>api.post('/v1/auth/resend-verification',{email}).then(r=>r.data),
  resetPassword:(password:string)=>api.post('/v1/auth/reset-password',{password}).then(r=>r.data),
  changePassword:(p:{current_password:string;new_password:string})=>api.post('/v1/auth/change-password',p).then(r=>r.data),
  getGoogleUrl:(redirectTo?:string)=>{const p=redirectTo?`?redirect_to=${encodeURIComponent(redirectTo)}`:'';return api.get(`/v1/auth/google/url${p}`).then(r=>r.data);},
  // Hands the refresh token from an e-mail-link / Google callback to the backend once, so it
  // sets the httpOnly cookie. Returns a fresh access token (the refresh token is rotated).
  establishSession:(refresh_token:string)=>api.post('/v1/auth/session',{refresh_token}).then(r=>r.data as {access_token:string;expires_in?:number}),
  googleCallback:(code:string)=>api.post('/v1/auth/google/callback',{code}).then(r=>r.data),
  register:(p?:{full_name?:string;country_of_residence?:string})=>api.post('/v1/auth/register',p??{}).then(r=>r.data),
  getMe:()=>api.get('/v1/auth/me').then(r=>r.data),
  
  getAvatarUploadUrl:(f:FileInfo)=>api.post('/v1/auth/avatar/upload-url',f).then(r=>r.data),
  updateContacts:(contacts:Array<{type:string;value:string;label?:string;country_code?:string;is_primary?:boolean}>)=>api.patch('/v1/auth/contacts',{contacts}).then(r=>r.data),
  registerPushToken:(token:string,platform:'web'|'ios'|'android')=>api.post('/v1/auth/push-token',{token,platform}).then(r=>r.data),
  sendTestPush:(delaySeconds=0)=>api.post('/v1/auth/push-test',{delay_seconds:delaySeconds}).then(r=>(r.data?.data??r.data) as PushTestResult),
  unregisterPushToken:(token:string)=>api.delete('/v1/auth/push-token',{data:{token}}).then(r=>r.data as{removed:boolean}),
  updateNotificationPrefs:(p:{push_enabled?:boolean;email_digest_enabled?:boolean})=>api.patch('/v1/auth/notification-preferences',p).then(r=>r.data),
  requestDataExport:()=>api.post('/v1/auth/data-export').then(r=>r.data),
  // services/auth.service.ts - add these methods

// Get user contacts
getUserContacts: (): Promise<{ contacts: UserContact[] }> =>
  api.get('/v1/auth/contacts').then(r => r.data),

// Add/update a contact
upsertContact: (data: { type: string; value: string; label?: string; country_code?: string; is_primary?: boolean }): Promise<{ contact: UserContact }> =>
  api.post('/v1/auth/contacts', data).then(r => r.data),

// Edit one contact in place (any subset of fields; null clears a label or country code)
updateContact: (contactId: string, changes: { type?: string; value?: string; label?: string | null; country_code?: string | null; is_primary?: boolean }): Promise<{ contact: UserContact }> =>
  api.patch(`/v1/auth/contacts/${contactId}`, changes).then(r => r.data),

// Delete a contact
deleteContact: (contactId: string): Promise<{ message: string }> =>
  api.delete(`/v1/auth/contacts/${contactId}`).then(r => r.data),
  // In auth.service.ts

// Update profile with all fields
updateProfile: (data: {
  full_name?: string;
  bio?: string;
  country_of_residence?: string;
  timezone?: string;
  avatar_url?: string;
  push_enabled?: boolean;
  email_digest_enabled?: boolean;
  preferred_language?: string;
}): Promise<{ user: User }> =>
  api.patch('/v1/auth/profile', data).then(r => r.data)
};