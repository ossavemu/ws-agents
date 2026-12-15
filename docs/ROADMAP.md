# Roadmap

Now: everything runs locally and on one Mac. Later, in this order:

1. **Admin panel.** A separate login with a generated strong user and password (not
   Clerk), to see every business and assign a plan, for example "franquicia" with a
   number of WhatsApp sessions. The daemon enforces the session limit on `start`.
2. **Production deploy.** Turso database, web on Vercel with real Clerk keys, daemon
   on an always-on machine behind a tunnel or a private network.
3. **Reminders.** WhatsApp reminder the day before each booking.
4. **Billing.** Charge the Profesional plan; the limit and the usage card already work.
5. **Decision model on real data.** Today it learns from invented chats. Once there
   are real conversations, let owners mark wrong decisions (the "Quitar bloqueo"
   button is the first signal) and retrain on those labels, never on message text
   copied out of the database.
6. **Knowledge.** Let the shop upload a menu or price list as a file.
