# The weather delay: a cropped live view of the weather service's page

The owner has no API and no widget of the weather service, only its page behind his own sign-in, and chose a cropped live view of that page. An old timer on a board is worse than none, so every rule below is about when the picture must go.

## His own window

- Settings › Weather delay opens Microsoft Edge (or Chrome) on the stadium PC, visible, with a profile of its own in the runtime folder (`weather-browser`). He signs in there. **Nothing is attached to the page while he does.** The Engine never reads a typed value, a cookie or a request, and never turns on the browser's network events, which would carry the sign-in.
- **Use this page** attaches to the page in front. A page with a password field is refused, also one in a frame. A sign-in in a frame of another site can't be seen that way: it is only never shown on a board. From then on clicks and keys in the window are ignored, so nobody changes the board by mistake; **Go back to the weather window** detaches and gives the window back.
- The browser is driven through a pipe to its own process (`browser-pipe.cjs`), not a network port, so no other program can drive the signed-in page.
- Kept in `weather-delay.json`: the page's address without anything after `?` or `#`, the crop and the words. The browser itself keeps the sign-in in its profile, as it does for any site. The window has to be opened again after PiRaiders starts.
- The whole page may show staff names or phone numbers. Its picture is only for the stadium PC's own screen, to draw the crop on. Another device sees the crop, never the page.

## When the countdown may be shown

A picture of the crop is taken about every 600 ms and may be shown only when all of this holds (`weather-look.cjs`, `weather-page.cjs`):

- Right before and right after it was taken, exactly one time in the crop, in front and visible, went down with the clock in the last 5 seconds. That is the only proof of a live countdown; a number that stands still, counts up or is more than 2.5 seconds off the clock is none, and one that is off twice within 20 seconds has to run right for 10 seconds first. A new strike sets it higher and it goes on.
- The page's own address answered in the last 12 seconds. A page counts on by itself without its service, so it is asked every 4 seconds, without his sign-in.
- The whole page was loaded again in the last 2 minutes, in case its data stopped while its clock ran on. When the reload brings no new page, the old one is covered after 8 seconds.
- The crew pressed **Put it on** while looking at a picture of the last 10 seconds. The countdown must still stand in that place, two thirds of the page's parts under the crop must be the same, and no new "all clear" may be in it.

Otherwise the output says "Delay in effect. Wait for the announcement." A sign-in, another address, no connection or two countdowns cover it at once. A countdown that is only missing keeps the last picture for 3 seconds (it flashes on the real page), or 8 while the page loads again. The output page has its own 3 second clock, so an Engine that stops answering is covered too.

## On the outputs

- The notice is a state of its own on an output, `delay`, over anything that plays. Only a press on Game Day puts it on, on one output or on every one that sends. **Only a Stop takes it off**: Play and the test pattern are refused (`DELAY_ON`), a new lineup too, and no switcher button can ask for it. Nothing says that it is safe again; the weather service and the announcer do.
- Long words get smaller and a message has four lines at most, so the countdown keeps its half of the board.
- It never fails for want of the page: without a picture it goes on in words.
- A lost page gets the notice back by itself, and one pressed while the page is away goes on as soon as it is back. A renderer that starts again comes back black, as it does for everything else, and has to be pressed again.
- There is one page and one agreed picture for all outputs. Put on without the countdown, it is without it everywhere.

## What it can't know

- When the service answers but stops telling its page of new strikes, the old countdown can stay until the page is loaded again, up to 2 minutes. The board is never the authority.
- It reads a countdown that is text with minutes and seconds (29:31, 29 min 31 s). One drawn as a picture, in a frame of another site or in minutes only is never shown, only covered.
- It was built against a made-up page (`tests/fixtures/weather-site.cjs`). The real page, Edge on the stadium PC and a real board are still to be tried, by the owner, before a game relies on it.
