# Decision Deck

Swipe through yes/no choices in Obsidian, Tinder-style. Works on desktop and mobile.

A card is any note with these properties:

```yaml
deck: "Deck name"
decision: pending        # the plugin writes yes | no | later
card_title: "Big text"
card_summary: "One or two lines"
card_kind: "Small label" # optional
card_order: 1            # optional
```

Swipe right = yes, left = archive (kept, never deleted). Buttons: ↶ Back (undo a mis-swipe), ✕ Archive, ⓘ Info (open the note), ↓ Later, ✓ Yes. Tabs show approved and archived cards, with Restore. Optional `card_plain` ("In plain words" box under the title), `card_rating` (x/10) and `card_note` show on the card.
Open it from the ribbon "layers" icon or the command "Decision Deck: Open decks".

Install on mobile with the BRAT plugin: add this repo.
