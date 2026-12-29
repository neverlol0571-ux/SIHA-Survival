# SIHA Survival

Mobile-first browser survival game prototype with a replaceable client and language-neutral protocol.

## Current implementation
- [x] Architecture, native-port strategy and versioned protocol.
- [x] Supabase project provisioned; account/profile/save/lobby tables have RLS enabled.
- [x] Responsive HTML game shell with keyboard/touch movement, resource collection and quest progress.
- [x] Client-side email registration/sign-in, profile lookup, cloud save/load and lobby create/list wired.
- [ ] Browser end-to-end authentication and cloud-save verification.
- [ ] Trusted real-time simulation server and multiplayer synchronization.
- [ ] Full 3D game systems, assets, audio and native Android build.

## Run locally
1. Install Node.js 20.19+ or 22.12+.
2. Run `npm install`.
3. Copy `.env.example` to `.env.local`; set the Supabase URL and publishable key.
4. Run `npm run dev`.

Without cloud configuration, the exploration game still runs offline.

Never place a service-role/secret key in browser code, APKs or source control. Supabase Realtime is transport, not a trusted simulation server.