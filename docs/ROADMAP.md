# Roadmap

Now: everything runs locally and on one Mac. Later, in this order:

1. **Admin panel.** Done, see [ACCOUNTS.md](ACCOUNTS.md); was: A separate login with a generated strong user and password (not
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

## Carried over from clientfy-bot

clientfy-bot (BuilderBot, 2025) had flows this project does not have yet. Kept here so
they are not lost; the left column is what it did, the right one where it stands.

| clientfy-bot                                                                                           | ws-agents                                                                                                     |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Intent detection (chat, appointment, document, picture, demo) with a separate LLM call                 | Done differently: one call, the model ends with `[[…]]` tags                                                  |
| 3 s message queue, typing signal                                                                       | Done (`ChatDebouncer`, `setTyping`)                                                                           |
| Voice notes transcribed                                                                                | Done (Deepgram), plus photos and PDFs read by Gemini                                                          |
| Booking link per customer (short URL), virtual or in-person appointment types with their own calendars | Booking in chat and at `/r/<slug>`. **Missing: appointment types** (virtual with a meeting link, in person)   |
| After a web booking, the bot confirms on WhatsApp and offers a reminder                                | Confirmation done. **Missing: reminder** the day before / an hour before                                      |
| Sends the shop's catalog, menu or price list (PDF, DOCX, XLSX…) when a customer asks                   | **Missing.** Owner uploads files; the model asks for them with a tag, the daemon sends them                   |
| Sends the shop's photos when asked                                                                     | **Missing**, same mechanism as files                                                                          |
| Answers from the shop's training documents (RAG over Pinecone)                                         | **Missing.** For small shops, extract the text once and keep it in the prompt; a vector store only if needed  |
| Follow-up campaign: 5 AI-written messages, every 12 h for 2 days, to people who chatted                | **Missing.** Needs care: unsolicited messages get numbers banned. At most one follow-up, inside 24 h, opt-out |
| WhatsApp demo for prospects: asks 5 questions about their business, then acts as their assistant       | Only the owner-side simulator. **Missing** on Clientfy's own sales number                                     |
| Live conversation monitor (SSE)                                                                        | Conversation pages, not live                                                                                  |
| Searches the shop's website while answering                                                            | Not planned: the profile and uploaded files are the source of truth                                           |
