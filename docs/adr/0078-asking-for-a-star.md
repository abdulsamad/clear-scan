# 78. Asking for a star, once, of people who keep coming back

Date: 2027-01-01 - Status: accepted

## Context

ClearScan is free and made by one person, and stars are how others find it on GitHub. The top bar's GitHub link asks for
nothing, and turning it into a request for regular users would be missed by most: people stop seeing a top bar.

## Decision

- **One line on the finished card, under its buttons:** "ClearScan is free, and I build it on my own. If it helps you, a
  star helps others find it.", with "Star on GitHub" and "Not now". It is shown as the offer of the app is (ADR 75), by
  the same code (`ask.ts`): after a download, in room that opened with the tap.
- **Only the star is yellow,** as on GitHub once given. A yellow button would compete with the download above it.
- **From the tenth file of their own.** By then they rely on it. Three was built first; the maintainer wanted it much
  later. Far beyond ten, almost nobody would reach it. The sample doesn't count, and a
  file with a page worth checking doesn't bring the question, as in ADR 75.
- **Asked once.** That it was asked is kept in the browser (`star-asked`) from when the line shows, so a star, a "Not now"
  and ignoring it are all an answer. Without storage nobody is asked.
- **One question to a card.** Where the app was offered, the star waits for another file.
- **The count stays on the device.** `ocr-used` (ADR 77) now holds how many files were converted instead of a 1. Neither it
  nor the answer is sent, so the site can't tell who starred.

## Considered

- **Changing the top bar's link for regular users:** easily missed, and a control that changes its meaning.
- **Asking for reports and contributions too:** three things to choose from, where one is easily done.
- **Asking on the first file, or again later:** before it has earned it, or nagging.

## Consequences

- People who had used the site before this start at one file, however many they converted.
- Tests: `apps/web/test/star.test.ts` and `e2e/star.spec.ts`.
