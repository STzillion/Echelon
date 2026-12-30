Echelon is a debate-driven social app where users can post opinions, challenge others to debates, and earn credibility through community voting. The app blends fast-paced discussion with structured rules to make debating engaging, competitive, and fair.

Tech Stack:

Frontend: React Native (Expo Router)

Backend: Supabase (Auth, Database, Real-time)

UI/UX: Custom animated interactions, polished navigation, glassmorphism effects

Auth: Supabase + Google OAuth

Data: Real-time sync between client and server

Getting Started
Prerequisites:

Node.js (v18+)

Expo CLI (npm install -g expo-cli)

Supabase project with configured database

Comment debates: A comment can have multiple independent debates. Post-rooted debates remain limited to one per post. Apply the Prisma migrations to the target database before using this feature.


