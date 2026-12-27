# Homeglow ✨

A light, fair household chores panel for Home Assistant.

Homeglow shows a handful of chores at a time. Tick them off, say who did it, and once all of them are cleared, tap **Refresh list** for the next lot. Nothing new appears until the list is finished, so nobody can dodge a chore by picking the ones they like. There are no deadlines. It just keeps nudging the forgotten jobs (dust the picture frames, wipe the skirting boards) round the whole house so everything gets a turn.

## What's in it

- **Today**: the chore board (5 by default) plus **Anytime chores**: everyday jobs like the dishwasher or mowing the lawn. You can always log those for points, but they never go on the board.
- **Done sheet**: tap a chore, tap who did it (tap two people to share the points), then tap Done. An Undo shows for 6 seconds afterwards.
- **Rounds**: done chores stay on the list, ticked off, until every one is cleared. Then a **Refresh list** button deals the next set. Tap a ticked-off chore to undo it.
- **Celebrations**: clearing the last chore of a round sends a soapy sponge scrubbing across the cards to wipe them away (tap **See what got done** to peek at them again). When the overall **House glow** reaches 100%, a glowing, sparkly party plays on every open screen, kitchen panel included. Preview both under **Chores → Settings → Celebrations**, which records nothing. With reduced motion turned on, the cards just fade and the party stays still.
- **Not required**: for when a chore doesn't need doing yet. It's swapped for another chore straight away (even mid-round) and stays off the board for half its "how often" time (at least a day). It earns no points and doesn't show in stats.
- **Leaderboard**: week, month or all time. Shows points, chores done, time spent, streaks, each person's favourite room, room-by-room "glow", and recent activity (each entry can be undone with two taps).
- **Insights**: how many chores (and minutes) a day the list needs to stay on top, compared with your daily target and what actually got done over the last 14 days. Breaks the load down by repeat time and by room, lists the biggest time takers (tap to change how often they repeat) and the chores falling furthest behind (tap to mark done), and suggests which repeat times to stretch to hit your target. Everything updates live as you tune chores.
- **Chores**: add, edit, archive or delete chores, grouped by room. Archived chores sit in a collapsed list at the bottom and can be restored any time. Chores loaded from a house list show a **Check me** badge until someone opens and saves them, because their time, effort and frequency are guesses. You can also edit any chore straight from Today using the pencil on its card. When you add a chore you can pick several rooms at once (e.g. "Hoover carpet" for Living Room, Landing and Office), and you get one chore per room. **Settings** lets you edit the room list, choose how many chores show at once, and hide people.
- **Tick and mark done**: every chore card (on **Today** and **Chores**) has a tick circle, always on. Tick everything you've done, or **Tick all** for a room once you've started ticking, then tap **Mark done** in the bar at the bottom, pick who did them, and they're all recorded at once. Each one counts in stats and points as a normal tick and resets its "how often" clock. Any that are on today's list get ticked off there too. One Undo takes the lot back. Tapping a card itself still logs just that one.
- **Last done**: each card says when it was last done and by whom ("Overdue · Last done 3 weeks ago by Sam"), or "Never done".
- **Search**: the **Chores** tab has a search box. Type any words from a chore's name or room ("hoover living") and the list narrows as you type. While searching, a room's **Tick these** only takes the chores that match.
- **House glow**: the share of surfacing chores that are still within their "how often" time. It's shown in the header and on the Today tab.

The people list comes straight from Home Assistant's **people** (Settings → People), with their photos, so there's nothing to set up in Homeglow. Add or remove someone in Home Assistant and they appear or disappear here. To leave someone out, such as a shared tablet account, hide them under **Chores → Settings → People**. Whoever is logged in is selected by default. On a shared kitchen panel, just tap the right person.

## How the board picks chores

Each time a slot opens, every surfacing chore gets a score and the highest one wins:

| Factor | Effect |
| --- | --- |
| Overdue-ness | days since last done ÷ "how often". Never done counts as 1.5. Capped at 3 so one chore can't hog the board |
| Not due yet | −1, so these only show when nothing else is due |
| Same room already on board | −0.6 each, which spreads the board across rooms |
| Neglected room | up to +0.5 if nobody has done anything in that room for a week |
| Quick win | +0.4 for a chore of 5 minutes or less if the board doesn't have one yet |
| Big job | −1 if the board already has one (30+ min or effort 4–5) |
| A pinch of randomness | up to +0.08, so ties don't always go the same way |

All of these are constants at the top of `logic.py` and easy to tune.

**Points** = minutes × (effort + 1) ÷ 10, at least 1. For example, 15 min at effort 3 is 6 pts. Rescuing an **overdue** chore (2× past its "how often") earns +50%. Shared chores split the points evenly.

## Install

### With HACS (recommended)

1. In Home Assistant, open **HACS**, then the **⋮** menu (top right), then **Custom repositories**.
2. Paste `https://github.com/loafwatch/homeglow`, choose type **Integration**, and click **Add**.
3. Search HACS for **Homeglow**, open it, click **Download**, then restart Home Assistant.
4. Go to **Settings → Devices & services → Add integration → Homeglow**. If you have a chore list, put it in place first (see below). Otherwise leave "Add some starter chores" ticked.
5. **Homeglow** appears in the sidebar for every user.

HACS shows an update whenever a new release is published here.

### Manually

Copy `custom_components/homeglow` into your Home Assistant `config/custom_components/` folder, restart, then follow step 4 above.

### Kitchen panel and phones

- Homeglow is a normal HA panel, so it works anywhere HA does: the companion app, your VPS URL, or the wall panel. Nothing extra needs exposing.
- On the wall panel, point the kiosk browser or HA app at `/homeglow`. Every screen updates live when anyone ticks something off.

### On a dashboard (great for phones)

Homeglow also comes as a dashboard card, so it can be a page of any dashboard, for example a phone dashboard with a bottom navigation bar. There's nothing to add under Resources: Homeglow loads the card for you.

1. Edit your dashboard and add a new view. Set its **View type** to **Panel (single card)**.
2. Add the card in YAML:

   ```yaml
   type: custom:homeglow-card
   ```

The card has no header of its own and leaves room at the bottom for a fixed bottom bar. A panel view shows only one card, so if you use a bottom bar card (such as Navbar card), put both in a vertical stack:

```yaml
- title: Homeglow
  path: homeglow
  type: panel
  cards:
    - type: vertical-stack
      cards:
        - type: custom:homeglow-card
        - type: custom:navbar-card
          # ...your usual navbar settings
```

## Your chore list

You can type chores in the app, or load a whole list at once from JSON files:

1. Create a folder called `homeglow` in your Home Assistant config folder (next to `configuration.yaml`).
2. Put one or more `.json` files in it, each holding a list of chores:

   ```json
   [
     {"name": "Clean the oven", "room": "Kitchen", "minutes": 45, "effort": 5, "longevity_days": 90, "icon": "mdi:stove"},
     {"name": "Empty the dishwasher", "room": "Kitchen", "minutes": 5, "effort": 1, "adhoc": true}
   ]
   ```

   `effort` goes from 1 to 5. `longevity_days` is "how often" in days (7, 14, 30, 90, 180 or 365 match the app's chips). `"adhoc": true` makes it an Anytime chore.
3. Restart Home Assistant.

On every start, Homeglow adds any chore it hasn't seen before, matched on room + name, and marks it **Check me**. Each chore is only imported once, so anything you delete, rename or edit in the app stays that way. The folder sits outside the integration, so HACS updates never touch it. If the folder is empty when you first set up Homeglow, you get a small set of generic starter chores instead.

## Data

Everything lives in `config/.storage/homeglow.data` and is included in normal HA backups. Uninstalling the integration removes the panel but keeps the data file.

## Developing

`logic.py` has no Home Assistant imports. Run `pytest tests` to test the picker, points and stats.
