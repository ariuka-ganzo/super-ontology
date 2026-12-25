# Stories (v0.10)

A story is a set of slides that walks through your charts one point at a time, with a title and a caption on each. Present it full screen, share it with a link, or export it as a PDF. The sample project has one: **Where the profit is**.

## Making a story

- **From a worksheet:** set up the view, then press **+ Story** in the worksheet's toolbar and pick a story (or **New story**). The view is added as the story's last slide.
- **In the story:** press **+** next to Stories in the sidebar, then **+ Chart slide** (pick a worksheet) or **+ Text slide**.

Each chart slide keeps **its own copy of the view** as it was when the slide was added: its fields, filters, sort and chart type. Changing the worksheet afterwards does not change the slide. So to show a chart in several states, add it, change the worksheet (another measure, a filter, another chart type), and add it again. **Update from worksheet** replaces a slide's view with the worksheet's current one.

For the selected slide, the panel on the right sets:

| Setting | What it does |
| --- | --- |
| Title and caption | Shown beside or below the chart. A blank line starts a paragraph; `**bold**` is bold. |
| Caption position | **Beside** (text on the left, chart on the right) or **Below** (title and text above the chart). |
| Chart | The slide's chart type, from the types that suit its fields, templates included. |
| Highlight | Values of the chart's first dimension to make stand out; the others are dimmed. |

Slides can be moved with ↑ and ↓ or by dragging them in the list, duplicated with ⧉ and deleted with ✕. Text slides have a title and text only, for an opening, a section break or a conclusion. Undo works for every change.

## Presenting

**▶ Present** opens the story full screen at the selected slide (or double-click a slide in the list).

| Key | |
| --- | --- |
| → , Page Down, Space, Enter | Next slide |
| ← , Page Up, Backspace | Previous slide |
| Home, End | First, last slide |
| P | Play or pause, when autoplay is on |
| Esc | End the presentation |

The dots at the bottom jump to any slide. When two slides in a row show the same kind of chart, the chart **moves from one state to the next**: bars grow and shrink to their new values, highlights fade, instead of the chart being drawn again. That is what makes a sequence like "Furniture sells the most… but Outdoor earns the most" easy to follow.

**Autoplay** (in the story's toolbar) moves to the next slide by itself every few seconds, with a progress bar; **Loop** starts again after the last slide, for a screen in a shop or a lobby.

## PDF

**Export PDF** saves every slide as one landscape A4 page, charts drawn as they appear when presenting. Useful for sending ahead of a meeting or printing handouts.

## Sharing

The **Share** dialog lists stories next to dashboards. Viewers of the link see each shared story as a tab and play it in the page, with the same controls (except autoplay, which they start themselves). As with dashboards, a link without Explore lets viewers query only the fields that shared slides use, and fields marked sensitive stay hidden unless the share shows them. See [SHARING.md](SHARING.md).

## Project format

Stories are saved in the project (`Project.stories`, project format 8). Super Ontology 0.9 and earlier refuse to open format 8 files.

## Code

- `src/shared/story/story.ts`: making, moving and naming slides; captions as paragraphs; the views a shared story may query. Unit tested in `tests/unit/stories.test.ts`.
- `src/renderer/src/views/StoryView.tsx`: the editor.
- `src/renderer/src/components/StoryPlayer.tsx`: a slide (`SlideView`), the presenter (`StoryPlayer`) and the PDF pages (`StoryPrint`). Slide text is sized by the slide's height (CSS container units), so a slide looks the same in the editor, full screen and on paper.
- Transitions: consecutive chart slides keep one ECharts chart, and `withMotion` (in `chart/options.ts`) gives its series ids by position, so ECharts animates the marks to their new values. `ViewChart` keeps drawing the previous view until the next view's data arrives, so the chart never draws a view with another view's data, and `Chart` only resizes when its size really changes (a resize ends running animations).
- `tests/e2e/stories.spec.ts` checks editing, presenting (including that bars move rather than regrow), adding a view from a worksheet and the PDF.
