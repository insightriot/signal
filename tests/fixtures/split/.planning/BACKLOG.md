# Backlog

A made-up project for trying the split check. The size picked for "Planner: water reminders" has four
checks. Its slices hold three: the one about quiet hours was lost when they were filed.

## Garden planner

### Planner: water reminders · slice 1 of 3
Send a reminder when a bed needs water.

Sizes:
- **As asked — one reminder a day (1x).** A reminder for each dry bed.
  Files: `src/remind.js`, `tests/remind.test.js`
  Checks:
  - A dry bed gets one reminder a day. `tests/remind.test.js`
  - A watered bed never gets one: every channel is read in `tests/remind.test.js`
- **Deeper — reminders you can live with (about 3x). Recommended.** Too big for one session.
  Files: all of *As asked*, plus `src/snooze.js`, `src/quiet.js` and their tests
  Checks: all of *As asked*, plus:
  - A snoozed bed stays quiet until tomorrow. `tests/snooze.test.js`
  - No reminder is sent between 21:00 and 07:00. `tests/quiet.test.js`
  Slices:
  - One reminder a day for a dry bed, from sensor to message.
  - Snooze a reminder until tomorrow.
  - Quiet hours at night.

Picked: Deeper
Files: `src/remind.js`, `tests/remind.test.js`
Checks:
- A dry bed gets one reminder a day. `tests/remind.test.js`
- A watered bed never gets one: every channel is read in `tests/remind.test.js`

### Snooze a water reminder until tomorrow
Slice of: Planner: water reminders

Someone who gets a reminder can put it off to the next day.

Checks:
- A snoozed bed stays quiet until tomorrow. `tests/snooze.test.js`

### Quiet hours for water reminders
Slice of: Planner: water reminders

Nobody is woken up by a dry bed.
