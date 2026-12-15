# Roadmap

Now: everything runs locally and on one Mac. Later, in this order:

1. **Admin panel.** A separate login with a generated strong user and password (not
   Clerk), to see every business and assign a plan, for example "franquicia" with a
   number of WhatsApp sessions. The daemon enforces the session limit on `start`.
2. **Production deploy.** Turso database, web on Vercel with real Clerk keys, daemon
   on an always-on machine behind a tunnel or a private network.
3. **Reminders.** WhatsApp reminder the day before each booking.
4. **Media.** Transcribe voice notes and read images before answering.
5. **Knowledge.** Let the shop upload a menu or price list as a file.
