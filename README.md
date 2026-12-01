# SYNC LIFE
Shared household calendar for two people. Working name; design approved for development direction, not pixel-level implementation.
 
## Governance
Product owner: final approval. ChatGPT: architecture, specifications and independent engineering review. Claude: implementation, tests and fixes. No phase advances without product owner approval following review.
 
## Scope
macOS desktop first, then iOS and Android; responsive web/PWA optional. Exactly three core calendars: each partner owns one work calendar and both can read both; family calendar jointly editable. Photo/screenshot/PDF rota import with explicit review before saving.
 
## Documents
- [Implementation instructions](CLAUDE.md)
- [Master engineering specification](docs/SPECIFICATION.md)
- [Visual design contract](docs/DESIGN.md)
- [Roadmap and acceptance gates](docs/ROADMAP.md)
 
Public repository contains source and synthetic fixtures only. Never commit real schedules, rota photos, secrets or personal data.
 
Reference: [Expenses-App](https://github.com/TwistedGenetics/Expenses-App), Electron/PWA packaging and GitHub Actions; its shared-file sync is not the authorization model for this project.
 
Status: planning only. No production app or database deployed.
