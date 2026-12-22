# Graphics from the Scheduler (issue #312, owner decision Q-093)

The contract is the Scheduler's `docs/engine/GRAPHICS_1.md`. Its schemas are copied byte for byte into `scripts/lib/graphics-schemas/` with their hashes, its made-up packages into `tests/fixtures/graphics-1/`. A schema whose hash changed stops the Engine from reading lineups at all.

## A package is checked before anything of it is kept

- `graphics-package.cjs` reads the zip from memory: its list of files, names, sizes, compression and total size first, then each file against `checksums.json`, then the OGraf manifest, then every field against the contract. One wrong thing refuses the whole package with the contract's own word. A field the contract does not list is refused, never ignored: an ignored one would show the maker's sample as if it were true.
- `graphics-store.cjs` unpacks into a new folder and renames it into place only after every check. A folder is named by the SHA-256 of its zip and never changes. A half-made folder is never found, and is removed by the next clean-up.
- The browser registers a graphic once by id and version, for as long as the page is open. So two packages with the same id and version and other bytes are refused (`version_conflict`).
- The package runs its own script inside the output page. It is trusted as far as the Scheduler is: whoever can write the exchange folder can already choose what is on the boards. The checks are against a broken or half-arrived package, not a hostile author.

## A graphic is one more item in an output's lineup

- It plays in the output's own page, beside the pictures, not in SPX: one Play, Next, Previous and Stop, the same switcher buttons, and the same proof that the output is black after Stop. The deck of an output holds its media first, then its graphics, one place each.
- Auto never moves onto a graphic and never leaves one. Only a press does.
- Next loads the graphic first, hidden. Until it has loaded the picture stays, so a broken graphic is a failed press and not a black board. Then the picture behind it is taken away.
- A graphic plays itself out when the next item comes or Stop is pressed, for at most 1.5 seconds; then it is removed whatever its script does. The Stop buttons for a picture are as fast as before.
- Playing in is waited for at most 3 seconds. After that the press counts as done and the graphic goes on.
- Update goes to a graphic that is on, and is kept for its next Play. An Update for one that is not on changes nothing on the output.
- New pictures beside a graphic that is on do not play it again. Its files keep one address for as long as the output is open, because the page keeps the script it once loaded and that script asks for files beside itself.
- Each file is served only when the package listed it, and is checked against its hash on every read.
- Logos come from the PC's own set at `/piraiders-logos/`, which the output page also answers.

## What only a real package can prove

Every package in the tests is made up. The first real `.ograf.zip` must confirm the member names inside `checksums.json` (the common spellings are accepted) and that real graphics draw correctly in CasparCG and over NDI on the stadium PC.
