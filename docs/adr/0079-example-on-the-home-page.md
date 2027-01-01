# 79. An example of the text before and after, on the home page

Date: 2027-01-01 - Status: accepted

## Context

The guide on bad OCR (ADR 62) shows a line as it is copied before and after. It says what the tool does faster than a
sentence, but most visitors never open that guide.

## Decision

- **Its own section between the tool and the Questions,** with the guide's example box. The first screen (ADR 61) is
  unchanged, so the upload button stays where it is on a phone.
- **Hidden once there are files.** They are what the visitor looks at then.
- **The box is hidden from assistive technology,** as on the guides: garbled letters read aloud say nothing. The
  paragraph beside it says the same in words.
- **No accuracy table here.** It compares with a command most visitors don't know. It stays on the guide.

## Consequences

- The box's styles are in `components.css`, shared with the guides. The example is made up, not a measured result: how
  often text comes out right is in the Questions.
