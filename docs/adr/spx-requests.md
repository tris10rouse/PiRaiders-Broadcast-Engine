# Which requests SPX answers, and what it does with their values

Decided 2026-12-23, from a read of the whole SPX server code. It is about SPX's own routes and its Socket.IO. Game Day's pages already had stricter rules.

**Before.** On the stadium PC itself, SPX answered every request without asking where it came from. A browser lets any website send requests to a program on the same PC, so a page open there could press Play, clear every output, stop SPX or delete a project. Worse, four SPX routes ran words from the request as program code, and one put them in a command line. A website could have run any program on the PC.

**Now, in every mode.**
- No route runs a value from a request as code (`utils/spx_safe.js`). A log level is one of a list, a language key is looked up, and a folder is opened by its path as one argument.
- `/CCG/control` and `/CCG/controljson` are gone. They called functions that SPX no longer has, so they only ever wrote an error to the log.
- A project or rundown in a request is one name, and a file that a page names is inside the data folder. An Excel file is inside `ASSETS`. A name such as `..` once let a delete or a save reach another folder.
- With an SPX login set, the background requests of SPX's pages need it too (`/api/files`, `/api/savefile` and `/api/saverundownfile` also take the API key), and so does a change of the login. `/api/readExcelData` stays open, because a graphic asks for it and a graphic has no login.

**Now, in Game Day mode, on this PC.** A request that another website's page made is refused (`scripts/lib/foreign-page.cjs`). The browser's own headers say so: `Origin`, `Sec-Fetch-Site` and `Referer`, which a page can hide but not write. `Host` must be a number or a name of this PC (alone, or ending in `.local` or its own Windows domain), because a website can point its own name at it. Still allowed:
- programs, which send none of these headers: Companion, scripts, CasparCG;
- pages this PC serves itself, on any port and by any of its names;
- a link to one of SPX's pages, and SPX's pictures, templates and output pages shown elsewhere.

A template opened from a file instead of from SPX's address has no origin, just like a website's hidden frame, so SPX refuses its commands and its data. The Engine loads its templates from SPX's address.

**What it does not cover.** Plain SPX mode keeps answering any page, as SPX intends for web controllers. By this PC's network address, an older browser may send a page's request with none of these headers, and it then looks like a program.
