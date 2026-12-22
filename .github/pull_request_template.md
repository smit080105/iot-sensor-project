## What and why

<!-- What does this change, and what problem does it solve? Link the issue: Closes #123 -->

## How it was tested

<!-- Commands run, devices/simulator used, screenshots for UI changes. -->

## Checklist

- [ ] `npm run lint`, `npm run format:check` and `npm test` pass in `backend/` and `frontend/`
- [ ] New inputs (HTTP or MQTT) are validated in `backend/src/validation.js`
- [ ] `backend/src/openapi.js` updated for API changes
- [ ] Database changes are a new file in `database/migrations/`
- [ ] `CHANGELOG.md` updated under *Unreleased*
- [ ] No secrets, certificates or `.env` files committed
