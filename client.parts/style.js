
    const CSS = `
      .dbmcp-page {
        height: 100%;
        overflow: auto;
        box-sizing: border-box;
        padding: 22px 26px 40px;
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-bg-base);
        font: inherit;
        font-size: 13px;
        line-height: 1.5;
        -webkit-font-smoothing: antialiased;
      }
      .dbmcp-head h1 {
        margin: 0;
        font-size: 18px;
        font-weight: 600;
        line-height: 1.4;
        letter-spacing: 0.01em;
      }
      /* The masthead is the panel's identity: title, then the state pills, then
         the two links. It sits on the page's own background, separated from the
         content below by the tab rule rather than by a box of its own. */
      .dbmcp-masthead {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 9px;
        margin: 0;
        min-height: 28px;
      }
      .dbmcp-masthead h1 {
        margin: 0;
        font-size: 19px;
        font-weight: 650;
        letter-spacing: -0.005em;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-masthead-spacer {
        flex: 1 1 auto;
      }
      .dbmcp-back {
        appearance: none;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border: 0;
        background: none;
        padding: 2px 6px 2px 0;
        font: inherit;
        font-size: 13px;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        border-radius: 6px;
      }
      .dbmcp-back:hover {
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-back-caret {
        font-size: 15px;
        line-height: 1;
      }
      /* The docs link is the one way out of the panel that is not a status pill:
         it keeps the plain-ink look of the back link (no border, no fill) so it
         cannot be mistaken for the connected/version pills beside it, and the
         arrow says the page opens somewhere else. */
      .dbmcp-docs {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 2px 6px;
        border-radius: 6px;
        font-size: 12px;
        line-height: 1.4;
        color: var(--dsw-alias-label-secondary);
        text-decoration: none;
        white-space: nowrap;
      }
      .dbmcp-docs:hover {
        color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary));
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);
      }
      .dbmcp-docs:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: 1px;
      }
      .dbmcp-docs-arrow {
        font-size: 11px;
        line-height: 1;
        opacity: 0.8;
      }
      /* The Web UI entry wears .dbmcp-docs so it reads as the same plain-ink
         link, but it is a <button> — the one element this masthead may not turn
         into an anchor — and a button arrives with the platform's own chrome.
         Left alone it drew as a grey box with a 2px outset bevel beside a link
         with no fill and no border. These are the same resets .dbmcp-back uses,
         spelled out so the two entries match pixel for pixel. */
      .dbmcp-webui {
        appearance: none;
        border: 0;
        margin: 0;
        background: none;
        font: inherit;
        font-size: 12px;
        line-height: 1.4;
        color: var(--dsw-alias-label-secondary);
        text-align: left;
        cursor: pointer;
      }
      /* Hovering a disabled button must not paint it, or it looks pressable
         while it is starting the server. The button also carries .dbmcp-docs,
         whose :hover would otherwise fill it anyway. */
      .dbmcp-webui:disabled,
      .dbmcp-webui:disabled:hover {
        opacity: 0.6;
        background: none;
        cursor: progress;
      }
      /* Seven tabs do not fit a sidebar. They used to be clipped, then they
         scrolled sideways with the bar hidden — which only traded one clipped tab
         for a half-cut pill whenever the active tab was the last one. The row
         wraps to a second line instead: nothing is hidden, and every pill stays
         whole. */
      .dbmcp-tabs {
        display: flex;
        flex-wrap: wrap;
        align-items: stretch;
        gap: 6px 8px;
        margin: 16px 0 0;
        border-bottom: 1px solid var(--dsw-alias-border-l1);
      }
      /* The active tab used to be a 2px underline and nothing else, which is the
         weakest possible signal on a row of eight words in the same colour. It now
         carries a filled pill and brand ink; the row keeps its rule so the tabs
         still read as a strip rather than as loose buttons. The gap above is the
         margin these pills need: at 2px a hovering tab touched the active one and
         the two fills read as a single blob. */
      .dbmcp-tab {
        appearance: none;
        border: 0;
        background: none;
        padding: 5px 11px 7px;
        margin-bottom: 5px;
        border-radius: 7px;
        font: inherit;
        font-size: 13px;
        line-height: 1.4;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        white-space: nowrap;
        transition: color 120ms ease, background 120ms ease;
      }
      /* The first pill sits on the same left edge as the masthead, the notices
         and the cards: its box is the thing that lines up, and the word inside
         keeps its own 11px inset. Pulling the pill left so the *text* landed on
         the heading's axis was the other way round, and it left the fill hanging
         11px outside every other box on the page. */
      .dbmcp-tab:first-child {
        margin-left: 0;
      }
      .dbmcp-tab:hover:not(.is-active) {
        color: var(--dsw-alias-label-primary);
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
      }
      .dbmcp-tab:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: -1px;
        border-radius: 7px;
      }
      .dbmcp-tab.is-active {
        color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary));
        font-weight: 600;
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, transparent);
      }
      .dbmcp-sub {
        margin: 6px 0 0;
        font-size: 13px;
        line-height: 1.6;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-toolbar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px;
        margin: 16px 0 18px;
      }
      .dbmcp-crumbs {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        margin: 14px 0 0;
        font-size: 13px;
      }
      .dbmcp-crumb {
        appearance: none;
        border: 0;
        background: none;
        padding: 4px 2px;
        font: inherit;
        color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary));
        cursor: pointer;
        border-radius: 4px;
        border-bottom: 2px solid transparent;
      }
      .dbmcp-crumb:hover {
        text-decoration: underline;
      }
      .dbmcp-crumb.is-current {
        color: var(--dsw-alias-label-primary);
        cursor: default;
        font-weight: 500;
        text-decoration: none;
        border-bottom-color: var(--dsw-alias-brand-primary);
      }
      .dbmcp-crumb-sep {
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-title-switch {
        appearance: none;
        border: 0;
        background: none;
        padding: 0;
        font: inherit;
        color: inherit;
        cursor: pointer;
        border-radius: 4px;
      }
      .dbmcp-title-switch:hover {
        color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-schema-head {
        margin-bottom: 10px;
      }
      .dbmcp-btn {
        appearance: none;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        line-height: 1.4;
        padding: 6px 14px;
        cursor: pointer;
        transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
      }
      .dbmcp-btn:hover:not(:disabled) {
        border-color: var(--dsw-alias-border-l2);
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, var(--dsw-alias-bg-layer-2));
      }
      .dbmcp-btn:active:not(:disabled) {
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 10%, var(--dsw-alias-bg-layer-2));
      }
      .dbmcp-btn:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: 2px;
      }
      .dbmcp-btn:disabled {
        opacity: 0.6;
        cursor: default;
      }
      /* The primary action is the one filled control on the page: an outlined
         button was indistinguishable from every secondary one next to it. */
      .dbmcp-btn.is-primary {
        border-color: var(--dsw-alias-brand-primary);
        background: var(--dsw-alias-brand-primary);
        color: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        font-weight: 500;
      }
      .dbmcp-btn.is-primary:hover:not(:disabled) {
        border-color: var(--dsw-alias-brand-primary);
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 86%, var(--dsw-alias-label-primary));
      }
      .dbmcp-btn.is-danger {
        border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-btn.is-danger:hover:not(:disabled) {
        border-color: var(--dsw-alias-state-error-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
      }
      .dbmcp-btn.is-small {
        font-size: 12px;
        padding: 3px 9px;
        border-radius: 7px;
      }
      /* The statement's run control is the page's primary action, so it is drawn
         at the size of an action rather than of a toolbar switch. The key hint
         rides inside it: a reader who never clicks it still learns Ctrl+Enter.
         Two classes, because .dbmcp-btn.is-primary also carries two and sets
         font-weight 500: a lone .dbmcp-sql-run at 0,1,0 would lose the
         cascade whatever its position. */
      .dbmcp-btn.dbmcp-sql-run {
        font-size: 14px;
        padding: 9px 18px;
        border-radius: 9px;
        font-weight: 600;
        display: inline-flex;
        align-items: center;
        gap: 8px;
      }
      .dbmcp-kbd {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        font-weight: 400;
        padding: 1px 6px;
        border-radius: 5px;
        border: 1px solid color-mix(in srgb, currentColor 35%, transparent);
        opacity: 0.75;
      }
      .dbmcp-btn.is-plain {
        border-color: transparent;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        padding: 3px 8px;
      }
      .dbmcp-btn.is-plain:hover:not(:disabled) {
        border-color: transparent;
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-btn.is-plain.is-danger {
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-btn.is-plain.is-danger:hover:not(:disabled) {
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 999px;
        padding: 2px 9px;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      /* A row used to carry half a dozen bordered pills, one of which was the
         only thing that could be clicked and looked exactly like the rest. The
         state words are plain text now; the switch below is the only chrome on
         the row, so what can be operated is what looks operable. */
      .dbmcp-note {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border: 0;
        padding: 0;
        font-size: 12px;
        font-weight: 400;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-note.is-broken {
        color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-label-primary));
      }
      /* The read-only / writable flip. A 36x20 track reads as a control at a
         glance, which is the one thing a pill with a status word on it never
         did — the word beside it still spells out which way the switch is.
         The filled track uses the ink token rather than the brand colour: at
         this size the brand read as a link, while ink reads as "this is
         switched on" in both themes (near-black on light, near-white on dark). */
      .dbmcp-switch {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        flex: 0 0 auto;
        padding: 0;
        border: 0;
        background: transparent;
        font-family: inherit;
        font-size: 12px;
        font-weight: 400;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
      }
      .dbmcp-switch-track {
        position: relative;
        flex: 0 0 auto;
        width: 36px;
        height: 20px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--dsw-alias-label-secondary) 32%, transparent);
        transition: background 140ms ease;
      }
      .dbmcp-switch-knob {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
        transition: transform 140ms ease;
      }
      .dbmcp-switch:hover:not(:disabled) {
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-switch.is-on {
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-switch.is-on .dbmcp-switch-track {
        background: var(--dsw-alias-label-primary);
      }
      .dbmcp-switch.is-on .dbmcp-switch-knob {
        transform: translateX(16px);
      }
      .dbmcp-switch:disabled {
        cursor: default;
        opacity: 0.55;
      }
      .dbmcp-switch:focus-visible .dbmcp-switch-track {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: 2px;
      }
      .dbmcp-hint.is-warn {
        color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-hint.is-error {
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      /* The identifier is the handle every MCP tool takes as its datasource
         argument, so it gets a chip of its own instead of trailing the target
         string: the label says what it is, the mono value is what gets pasted
         into chat. */
      .dbmcp-idchip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        max-width: 100%;
        padding: 1px 9px;
        border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 32%, transparent);
        border-radius: 999px;
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent);
        color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary));
        font-family: inherit;
        font-size: 11px;
        line-height: 1.6;
        cursor: pointer;
        transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
      }
      .dbmcp-idchip:hover {
        border-color: var(--dsw-alias-brand-primary);
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent);
      }
      .dbmcp-idchip-key {
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.02em;
        text-transform: uppercase;
        opacity: 0.75;
        white-space: nowrap;
      }
      .dbmcp-idchip-value {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
        font-weight: 600;
      }
      .dbmcp-idchip.is-copied {
        border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, transparent);
        background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
        color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-idchip-mark {
        font-size: 11px;
        line-height: 1;
      }
      .dbmcp-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
        gap: 16px;
        align-items: start;
      }
      .dbmcp-grid.is-single {
        grid-template-columns: minmax(0, 1fr);
      }
      /* A card sits one step above the page: a hairline border, a faint lift and
         a slightly tighter header. Without the shadow every card and every row
         shared the same plane, which is what made the panel read as a wireframe
         rather than a surface. */
      .dbmcp-card {
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 12px;
        background: var(--dsw-alias-bg-layer-1);
        padding: 10px 14px 12px;
        min-width: 0;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
      }
      .dbmcp-audit-filters {
        margin-bottom: 2px;
        align-items: center;
      }
      /* The search row takes the full width above the chips; the box grows and
         the clear button keeps its own size. Wrapping matters on a narrow card:
         the box never pushes the button off the edge. */
      .dbmcp-audit-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 8px;
        margin-bottom: 6px;
      }
      /* A layout rule, not a skin: the box keeps the .dbmcp-input border and
         surface and only says how much room it may take. */
      .dbmcp-audit-search {
        flex: 1 1 220px;
        min-width: 0;
      }
      .dbmcp-audit-client-filter {
        margin-left: auto;
        max-width: 200px;
      }
      .dbmcp-audit-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      /* An error is the row you came looking for: tint the whole row, not just
         the small outcome pill, so it stays visible in a long list. */
      .dbmcp-audit.is-error {
        border-left: 3px solid var(--dsw-alias-state-error-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, var(--dsw-alias-bg-layer-1));
      }
      .dbmcp-audit.is-slow .dbmcp-audit-ms {
        color: #b8860b;
        font-weight: 600;
      }
      .dbmcp-audit.is-very-slow .dbmcp-audit-ms {
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
        font-weight: 600;
      }
      .dbmcp-audit {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 8px;
        padding: 4px 10px 5px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1);
        font-size: 13px;
        min-width: 0;
        box-sizing: border-box;
      }
      .dbmcp-audit-time {
        color: var(--dsw-alias-label-secondary);
        font-variant-numeric: tabular-nums;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        white-space: nowrap;
      }
      .dbmcp-audit-tool {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        color: var(--dsw-alias-label-primary);
        padding: 1px 7px;
        border-radius: 999px;
        border: 1px solid var(--dsw-alias-border-l1);
      }
      /* Who ran the call. Narrower than the tool pill: the tool name is the
         thing you scan for, the caller is the thing you check afterwards. */
      .dbmcp-audit-client {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        max-width: 220px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dbmcp-audit-ok {
        font-size: 12px;
      }
      .dbmcp-audit-ok.is-ok {
        color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-audit-ok.is-error {
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      /* The statement is the payload of an audit row: the one thing you come to
         this tab to read. It used to be secondary-coloured text inline with the
         metadata, which made a query look like a caption. It now gets its own
         recessed block, ink on the base surface with a brand rule down the left,
         so the row reads as "these facts about that statement". */
      .dbmcp-audit-sql {
        display: block;
        width: 100%;
        margin-top: 1px;
        padding: 5px 9px;
        border-left: 3px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent);
        border-radius: 4px 8px 8px 4px;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12.5px;
        line-height: 1.45;
        color: var(--dsw-alias-label-primary);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        tab-size: 2;
        user-select: text;
        /* The Host keeps up to 2000 characters of a statement. Rendering all of
           it inline would let one long query push the rest of the audit out of
           sight; the block scrolls instead, and the text stays selectable. */
        max-height: 240px;
        overflow-y: auto;
      }
      .dbmcp-audit-sql.is-error {
        border-left-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 65%, transparent);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, var(--dbmcp-recess, var(--dsw-alias-bg-base)));
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      /* One height for everything in the strip — the two arrows, every number
         and the ellipses — so the band never steps when a box grows to fit a
         two-digit number, and 28px has a single place to be changed. */
      .dbmcp-audit-pager,
      .dbmcp-audit-page-btn,
      .dbmcp-audit-pager .dbmcp-audit-prev,
      .dbmcp-audit-pager .dbmcp-audit-next {
        --dbmcp-audit-pager-height: 28px;
      }
      .dbmcp-audit-pager {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 6px 8px;
        margin: 2px 0 4px;
      }
      .dbmcp-audit-caret {
        font-size: 15px;
        line-height: 1;
      }
      /* The two arrows share the number boxes' height, so the strip is one band
         and does not jump when a number becomes a two-digit one. */
      .dbmcp-audit-pager .dbmcp-audit-prev,
      .dbmcp-audit-pager .dbmcp-audit-next {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        box-sizing: border-box;
        height: var(--dbmcp-audit-pager-height);
        padding: 0 10px;
      }
      .dbmcp-audit-pages {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
      }
      /* A fixed box per number, so the row does not shuffle sideways as the
         reader walks from page 9 to page 10. */
      .dbmcp-audit-page-btn {
        box-sizing: border-box;
        min-width: 30px;
        height: var(--dbmcp-audit-pager-height);
        padding: 0 7px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 6px;
        background: transparent;
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        cursor: pointer;
        transition: border-color 120ms ease, background 120ms ease;
      }
      .dbmcp-audit-page-btn:hover:not(:disabled) {
        border-color: var(--dsw-alias-border-l2);
      }
      .dbmcp-audit-page-btn:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .dbmcp-audit-page-btn.is-current {
        border-color: var(--dsw-alias-brand-primary);
        background: var(--dsw-alias-brand-primary);
        color: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        cursor: default;
      }
      .dbmcp-audit-page-btn.is-gap {
        border-color: transparent;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-audit-page-controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 12px;
        margin: 4px 0 6px;
      }
      /* The count takes the room it needs and the two controls sit right of it,
         which is the order a reader looks for them in. */
      .dbmcp-audit-summary {
        flex: 1 1 auto;
        min-width: 0;
      }
      /* Both rows are a label and its control side by side, so they share one
         rule: the text never wraps away from the box it names. */
      .dbmcp-audit-pagesize-label,
      .dbmcp-audit-jump-label {
        display: flex;
        align-items: center;
        gap: 6px;
        white-space: nowrap;
      }
      /* The panel's select and input are full width by default; here they sit
         in a row, so both are scoped to out-specify that base rule. */
      .dbmcp-audit-page-controls .dbmcp-audit-pagesize {
        width: auto;
        min-width: 76px;
        padding: 4px 6px;
        font-size: 12px;
      }
      .dbmcp-audit-page-controls .dbmcp-audit-jump {
        width: 72px;
        padding: 4px 6px;
        font-size: 12px;
        text-align: center;
      }
      .dbmcp-schema-wrap {
        display: flex;
        flex-direction: column;
        gap: 12px;
        /* The panel is a sidebar, so its own width — not the viewport's — decides
           whether two columns still fit. The wrapper is the container because an
           element cannot answer a query about its own size. */
        container-type: inline-size;
      }
      .dbmcp-schema {
        display: grid;
        grid-template-columns: minmax(160px, 220px) minmax(0, 1fr);
        gap: 18px;
        align-items: start;
      }
      /* One column when the panel is narrow: the rail keeps its own scroll box
         above the column list instead of squeezing the names to two characters. */
      @container (max-width: 560px) {
        .dbmcp-schema {
          grid-template-columns: minmax(0, 1fr);
        }
        .dbmcp-schema-groups {
          max-height: 300px;
        }
      }
      .dbmcp-schema-side {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
        padding: 12px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 12px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-schema-main {
        min-width: 0;
      }
      /* The include-system switch and "list everything" button sit on one line
         under the filter: both widen what the tree below shows, so they belong
         together and not mixed into the table rows. */
      .dbmcp-schema-scope {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .dbmcp-schema-scope .dbmcp-switch {
        margin: 0;
      }
      .dbmcp-schema-all {
        margin-left: auto;
      }
      .dbmcp-schema-hidden {
        overflow-wrap: anywhere;
      }
      /* The scene rail. Same box as the catalogue rail beside it, but the rows are
         buttons — a scene is picked, not opened — so the scroll box lives here and
         the page keeps its height no matter how many scenes are saved. */
      .dbmcp-scene-list {
        display: flex;
        flex-direction: column;
        gap: 2px;
        max-height: 420px;
        overflow: auto;
      }
      .dbmcp-scene-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        padding: 6px 8px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        text-align: left;
        cursor: pointer;
        transition: background 100ms ease, border-color 100ms ease;
      }
      .dbmcp-scene-row:hover {
        background: var(--dsw-alias-bg-layer-2);
      }
      .dbmcp-scene-row.is-active {
        border-color: var(--dsw-alias-brand-primary);
        background: var(--dsw-alias-bg-layer-2);
      }
      .dbmcp-scene-row .dbmcp-pill {
        flex: 0 0 auto;
      }
      /* A scene name is typed by the reader, so it can be long; the count pill is
         what must stay whole. */
      .dbmcp-scene-name {
        min-width: 0;
        flex: 1 1 auto;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dbmcp-scene-detail {
        display: flex;
        flex-direction: column;
        gap: 14px;
        min-width: 0;
      }
      .dbmcp-scene-block {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
        padding-top: 12px;
        border-top: 1px solid var(--dsw-alias-border-l1);
      }
      .dbmcp-scene-members {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .dbmcp-scene-member {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-width: 0;
        padding: 5px 8px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-scene-member-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-scene-member .dbmcp-btn {
        flex: 0 0 auto;
      }
      /* The catalogue picker: a search box and a wrap of candidate chips, scrolling
         on its own so a wide schema does not push the detail panes off the page. */
      .dbmcp-scene-picker {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
        padding: 10px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-scene-candidates {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        max-height: 180px;
        overflow: auto;
      }
      .dbmcp-scene-links {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      /* A join row is a link into the Relations page, so it is a button that looks
         like the edge rows there — path on the left, status chip on the right. */
      .dbmcp-scene-link {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 100%;
        min-width: 0;
        padding: 6px 8px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        color: var(--dsw-alias-label-primary);
        font: inherit;
        text-align: left;
        cursor: pointer;
        transition: background 100ms ease, border-color 100ms ease;
      }
      .dbmcp-scene-link:hover {
        background: var(--dsw-alias-bg-layer-2);
        border-color: var(--dsw-alias-border-l2);
      }
      /* The path wraps instead of truncating: at a narrow width an ellipsis cut the
         target column, which is the half of the join a reader came here to see. */
      .dbmcp-scene-link .dbmcp-edge-path {
        min-width: 0;
        overflow-wrap: anywhere;
        line-height: 1.35;
      }
      .dbmcp-scene-link .dbmcp-pill {
        flex: 0 0 auto;
      }
      /* A member with no confirmed join stacks: its name and toggle on one line, then
         what it does connect to, then the candidates the catalogue suggests. */
      .dbmcp-scene-member.is-block {
        flex-direction: column;
        align-items: stretch;
        gap: 6px;
      }
      .dbmcp-scene-member-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-width: 0;
      }
      .dbmcp-scene-member-head .dbmcp-btn {
        flex: 0 0 auto;
      }
      /* The adopt row: the names this table joins outside the scene, each one a
         button that takes that table into the membership list. */
      .dbmcp-scene-adopt {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      .dbmcp-scene-candidate {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-scene-why {
        font-size: 11px;
        color: var(--dsw-alias-label-secondary);
      }
      /* Business keys: one card per key — the name and the "input" radio on the
         first line, one column choice per member table under it. */
      .dbmcp-scene-aliases {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .dbmcp-scene-alias {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-scene-alias .dbmcp-input {
        min-width: 120px;
        flex: 0 1 auto;
      }
      .dbmcp-scene-alias-input {
        align-items: center;
        gap: 6px;
        flex: 0 0 auto;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-scene-alias-cols {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 6px;
      }
      /* The preview answers "does this value live in these columns", so the row
         that found nothing is the one to look at: it is tinted, never hidden. */
      .dbmcp-scene-preview {
        width: 100%;
        font-size: 12px;
      }
      .dbmcp-scene-preview tr.is-zero td {
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent);
      }
      /* Weak links: a flat row of small controls — stage, its column, the column
         to compare, the rule, and the minutes box only for that rule. */
      .dbmcp-scene-weak {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .dbmcp-scene-weak-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border: 1px dashed var(--dsw-alias-border-l2);
        border-radius: 8px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-scene-weak-row .dbmcp-input,
      .dbmcp-scene-weak-row .dbmcp-select {
        flex: 0 1 auto;
        min-width: 110px;
      }
      .dbmcp-scene-weak-minutes {
        min-width: 64px;
        flex: 0 0 auto;
      }
      .dbmcp-scene-actions {
        align-items: center;
        flex-wrap: wrap;
      }
      /* Deleting a scene is a second click and a sentence about what survives it;
         the box is tinted with the error state so it does not read as routine. */
      .dbmcp-scene-confirm {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 10px;
        border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l1));
        border-radius: 10px;
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, var(--dbmcp-recess, var(--dsw-alias-bg-base)));
      }
      /* Sub-view header row: where you came from, which connection it is, and
         the identifier to hand to the agent — all on one line. */
      .dbmcp-view-bar {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        min-width: 0;
        margin-bottom: 12px;
      }
      .dbmcp-view-target {
        min-width: 0;
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        word-break: break-all;
      }
      .dbmcp-schema-head {
        display: flex;
        align-items: baseline;
        gap: 10px;
        font-size: 12px;
        font-weight: 600;
        color: var(--dsw-alias-label-secondary);
      }
      /* The qualified name of the open table: the same truncation rule as the
         rail, so a long name cannot push the column count out of the card. */
      .dbmcp-schema-title {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-schema-head .dbmcp-hint {
        flex: 0 0 auto;
      }
      .dbmcp-schema-tables {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
        max-height: 420px;
        overflow: auto;
      }
      .dbmcp-schema-groups {
        display: flex;
        flex-direction: column;
        gap: 10px;
        max-height: 460px;
        overflow: auto;
      }
      .dbmcp-schema-group {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .dbmcp-schema-group-head {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        padding: 5px 6px;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font: inherit;
        font-size: 12px;
        font-weight: 650;
        letter-spacing: 0.01em;
        text-align: left;
        cursor: pointer;
        transition: background 100ms ease;
      }
      .dbmcp-schema-group-head:hover {
        background: var(--dsw-alias-bg-layer-2);
      }
      .dbmcp-schema-caret {
        width: 12px;
        flex: 0 0 auto;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-schema-group-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dbmcp-schema-table {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        padding: 6px 8px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        text-align: left;
        cursor: pointer;
        transition: background 100ms ease, border-color 100ms ease;
      }
      /* A GaussDB catalog hands out names like
         global_plancache_status_global_recovery_status — longer than the rail is
         wide. The name gets the room, truncates with an ellipsis, and keeps the
         full value in its title; the kind pill never shrinks. */
      .dbmcp-schema-name {
        min-width: 0;
        flex: 1 1 auto;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dbmcp-schema-table .dbmcp-pill {
        flex: 0 0 auto;
      }
      .dbmcp-schema-table:hover {
        background: var(--dsw-alias-bg-layer-2);
      }
      .dbmcp-schema-table.is-active {
        border-color: var(--dsw-alias-brand-primary);
        background: var(--dsw-alias-bg-layer-2);
      }
      .dbmcp-schema-tablegrid {
        width: 100%;
        border-collapse: collapse;
        font-size: 13px;
        margin-top: 8px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        overflow: hidden;
      }
      /* Five columns of column names, types and defaults do not fit a narrow
         sidebar. The wrapper scrolls rather than letting the rightmost columns
         fall off the panel edge; the table keeps a readable floor so the type
         column still wraps in words instead of one character per line. */
      .dbmcp-schema-tablewrap {
        overflow-x: auto;
        border-radius: 10px;
      }
      .dbmcp-schema-tablewrap .dbmcp-schema-tablegrid {
        min-width: 320px;
      }
      .dbmcp-schema-tablegrid th,
      .dbmcp-schema-tablegrid td {
        text-align: left;
        padding: 5px 9px;
        border-bottom: 1px solid var(--dsw-alias-border-l1);
        vertical-align: top;
      }
      .dbmcp-schema-tablegrid tbody tr:hover {
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-schema-tablegrid tr:last-child td {
        border-bottom: none;
      }
      .dbmcp-schema-tablegrid th {
        font-weight: 600;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-schema-note {
        margin-top: 10px;
      }
      /* The column search over the grid: narrower than the grid so it reads as a
         filter for the list under it, and the same field the table search uses. */
      .dbmcp-schema-colfilter {
        margin-top: 8px;
        max-width: 240px;
      }
      .dbmcp-schema-colfilter .dbmcp-input {
        width: 100%;
        box-sizing: border-box;
        padding: 4px 8px;
        font-size: 12px;
      }
      .dbmcp-mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
      }
      .dbmcp-endpoint {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        margin: 8px 0 12px;
      }
      /* The URL and its three controls share one line. The URL grows into the
         leftover space but keeps a basis wide enough to stay readable; when the
         panel is too narrow for both, the controls wrap underneath instead of
         squeezing the address into a stub. */
      .dbmcp-endpoint-url {
        flex: 1 1 260px;
        min-width: 0;
        padding: 6px 10px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
        color: var(--dsw-alias-label-primary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        user-select: all;
      }
      /* The port used to be a bare box between two buttons with only an
         aria-label: on screen nothing said what it held. It carries a visible
         label now, so the row reads "copy · port 8765 · stop". */
      .dbmcp-port-label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-port {
        flex: 0 0 78px;
        width: 78px;
        text-align: center;
        font-variant-numeric: tabular-nums;
      }
      /* The three controls travel as one group so they wrap as a unit under the
         URL rather than splitting across two lines. */
      .dbmcp-endpoint-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 0 0 auto;
      }
      .dbmcp-clients {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .dbmcp-client {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 6px 9px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1);
        transition: border-color 120ms ease;
      }
      .dbmcp-client:hover {
        border-color: var(--dsw-alias-border-l2);
      }
      .dbmcp-client-main {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        flex: 1 1 auto;
      }
      .dbmcp-client-name {
        font-size: 13px;
        font-weight: 500;
      }
      .dbmcp-client-main .dbmcp-hint {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dbmcp-client-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: 0 0 auto;
      }
      .dbmcp-tools-head {
        display: flex;
        align-items: baseline;
        gap: 10px;
        margin: 16px 0 8px;
        flex-wrap: wrap;
      }
      .dbmcp-tools-title {
        margin: 0;
        font-size: 13px;
        font-weight: 650;
        letter-spacing: -0.003em;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-tools {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      /* One section per group: the header carries the label, the count and the
         group switch, so a group can be emptied without visiting every row. */
      .dbmcp-tool-group {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .dbmcp-tool-group + .dbmcp-tool-group {
        margin-top: 12px;
      }
      .dbmcp-tool-group-head {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 22px;
        padding: 0 2px;
        /* The heading is the fold control: the arrow says so, and the whole row
           is the hit area rather than a 14px triangle. */
        cursor: pointer;
        border-radius: 6px;
      }
      .dbmcp-tool-group-head:hover {
        background: var(--dsw-alias-bg-layer-2);
      }
      .dbmcp-tool-group.is-folded .dbmcp-tool-group-name {
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-tool-group-name {
        margin: 0;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: -0.002em;
        color: var(--dsw-alias-label-primary);
        white-space: nowrap;
      }
      .dbmcp-tool-group-count {
        margin-left: auto;
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-tool-group .dbmcp-tool {
        margin-left: 22px;
      }
      .dbmcp-tool {
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 4px 9px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 9px;
        background: var(--dsw-alias-bg-layer-1);
        cursor: pointer;
        min-width: 0;
        transition: border-color 120ms ease, background 120ms ease;
      }
      .dbmcp-tool:hover {
        border-color: var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2);
      }
      .dbmcp-tool.is-off .dbmcp-tool-main {
        opacity: 0.6;
      }
      /* Same control as the global write switch, so "on" looks the same on both
         pages. It sits where the checkbox used to, and the row itself still
         toggles: the switch stops propagation, so a click on it is one flip. */
      .dbmcp-tool .dbmcp-switch {
        margin-left: 1px;
      }
      .dbmcp-limit-unit { font-size: 12px; color: var(--dsw-alias-label-secondary); }
      /* One card holds the numbers and the long-text setting, one setting per
         line: a labelled control on top, its explanation underneath. */
      .dbmcp-render-fields {
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .dbmcp-render-field {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
      }
      .dbmcp-render-head {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .dbmcp-render-label {
        font-size: 12px;
        font-weight: 500;
        color: var(--dsw-alias-label-primary);
        white-space: nowrap;
      }
      .dbmcp-render-hint {
        margin: 0;
        font-size: 12px;
        line-height: 1.45;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-render-input {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .dbmcp-render-field .dbmcp-limit {
        width: 72px;
        padding: 2px 6px;
        font-size: 12px;
        text-align: center;
        font-variant-numeric: tabular-nums;
      }
      .dbmcp-textpolicy-select {
        width: auto;
        min-width: 160px;
      }
      .dbmcp-tool-main {
        display: flex;
        flex-direction: column;
        gap: 0;
        min-width: 0;
        flex: 1 1 auto;
      }
      .dbmcp-tool-name {
        font-family: var(--dbmcp-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 12px;
        line-height: 1.4;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-tool-desc {
        font-size: 12px;
        line-height: 1.35;
        color: var(--dsw-alias-label-secondary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dbmcp-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 10px;
        min-height: 22px;
      }
      .dbmcp-card-title {
        margin: 0;
        font-size: 13px;
        font-weight: 650;
        letter-spacing: -0.003em;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-empty {
        padding: 26px 10px;
        text-align: center;
        color: var(--dsw-alias-label-secondary);
        font-size: 13px;
        line-height: 1.7;
      }
      .dbmcp-empty strong {
        display: block;
        margin-bottom: 6px;
        color: var(--dsw-alias-label-primary);
        font-weight: 600;
      }
      .dbmcp-empty p {
        margin: 0 auto;
        max-width: 34em;
      }
      .dbmcp-rows {
        display: flex;
        flex-direction: column;
        gap: 3px;
        font-size: 13px;
        line-height: 1.5;
      }
      /* The list is a table: an id, a name and the data sources are three
         different kinds of thing, and three columns read across far better than
         a line of run-on text. It opens expanded, because a limit is set by the
         agent and the panel is the only place it can be read — hiding it behind
         a click made it invisible to the person who has to check it. The box
         scrolls and the header sticks, so a long list never pushes the page
         around. */
      .dbmcp-scope-box {
        margin-top: 10px;
        max-height: 280px;
        overflow: auto;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
      }
      .dbmcp-scope-table {
        width: 100%;
        border-collapse: collapse;
        table-layout: fixed;
      }
      .dbmcp-scope-th {
        position: sticky;
        top: 0;
        z-index: 1;
        padding: 6px 10px;
        text-align: left;
        font-size: 11px;
        font-weight: 500;
        letter-spacing: 0.02em;
        color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-layer-1);
        border-bottom: 1px solid var(--dsw-alias-border-l1);
        white-space: nowrap;
      }
      .dbmcp-scope-th.is-id {
        width: 40%;
      }
      .dbmcp-scope-th.is-title {
        width: 28%;
      }
      .dbmcp-scope-th.is-sources {
        width: 26%;
      }
      .dbmcp-scope-th.is-action {
        width: 48px;
      }
      .dbmcp-scope-cell {
        padding: 7px 10px;
        vertical-align: top;
        min-width: 0;
        font-size: 12px;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-scope-row + .dbmcp-scope-row .dbmcp-scope-cell {
        border-top: 1px solid var(--dsw-alias-border-l1);
      }
      /* A parked row is informational: the limit belongs to a conversation that
         is no longer in the list, so it is dimmed rather than given a remove
         button the user cannot act on here. */
      .dbmcp-scope-row.is-parked .dbmcp-scope-cell {
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-scope-cell.is-action {
        text-align: right;
        white-space: nowrap;
      }
      /* The id is shown in full: it is the only thing the user can match against
         their own logs, so it wraps instead of being shortened. */
      .dbmcp-scope-id {
        display: block;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        line-height: 1.45;
        color: var(--dsw-alias-label-secondary);
        word-break: break-all;
      }
      .dbmcp-scope-title {
        display: block;
        font-weight: 500;
        color: var(--dsw-alias-label-primary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dbmcp-scope-none {
        color: var(--dsw-alias-label-secondary);
        font-style: italic;
      }
      .dbmcp-scope-sources {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .dbmcp-scope-chip {
        max-width: 100%;
        padding: 0 6px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 999px;
        background: var(--dsw-alias-bg-layer-1);
        font-size: 11px;
        line-height: 1.6;
        color: var(--dsw-alias-label-secondary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dbmcp-scope-tag {
        font-size: 11px;
        color: var(--dsw-alias-label-secondary);
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 999px;
        padding: 0 6px;
        white-space: nowrap;
      }
      .dbmcp-scope-note .dbmcp-scope-cell {
        padding: 8px 10px 4px;
        font-size: 11px;
        color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-layer-1);
        border-top: 1px solid var(--dsw-alias-border-l1);
      }
      .dbmcp-scope-remove {
        padding: 0 5px;
        border: 0;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font-size: 14px;
        line-height: 1.4;
        cursor: pointer;
        border-radius: 5px;
      }
      .dbmcp-scope-remove:hover:not(:disabled) {
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-scope-remove:disabled {
        cursor: default;
        opacity: 0.5;
      }
      .dbmcp-row {
        display: grid;
        grid-template-columns: 116px minmax(0, 1fr);
        column-gap: 10px;
        align-items: baseline;
        padding: 3px 8px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dsw-alias-bg-layer-1);
        min-width: 0;
      }
      .dbmcp-k {
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-v {
        color: var(--dsw-alias-label-primary);
        word-break: break-all;
      }
      /* A value made of text plus a control needs its own breathing room. */
      .dbmcp-inline {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px;
        min-width: 0;
      }
      /* The lines a running install prints. A fixed height that scrolls beats
         a box that grows: the diagnostics card must not move the rows the
         reader is aimed at while they are waiting on it. */
      .dbmcp-setup-log {
        margin: 0;
        max-height: 180px;
        overflow: auto;
        padding: 8px 10px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 6px;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        color: var(--dsw-alias-label-secondary);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        line-height: 1.5;
        white-space: pre-wrap;
        word-break: break-all;
      }
      .dbmcp-dot {
        display: inline-block;
        width: 6px;
        height: 6px;
        border-radius: 50%;
        margin-right: 6px;
        background: var(--dsw-alias-state-idle-primary);
      }
      .dbmcp-dot.is-ok {
        background: var(--dsw-alias-state-success-primary);
      }
      .dbmcp-dot.is-error {
        background: var(--dsw-alias-state-error-primary);
      }
      .dbmcp-error {
        border: 1px solid var(--dsw-alias-state-error-primary);
        border-radius: 12px;
        padding: 16px 18px;
        color: var(--dsw-alias-label-primary);
        font-size: 13px;
        line-height: 1.6;
      }
      .dbmcp-error code {
        display: block;
        margin: 8px 0 12px;
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        word-break: break-all;
      }
      .dbmcp-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin: 0;
        padding: 0;
        list-style: none;
        /* Rows answer their own width, not the viewport's: in a narrow panel the
           four row buttons used to squeeze into a two-character column. The
           query sits further down, after the rules it overrides. */
        container-type: inline-size;
      }
      /* Rows get a hover plane of their own so a pointer anywhere over the row
         knows which row it is about — the row is a big click target for the
         switch, and previously nothing moved under the cursor. */
      .dbmcp-item {
        display: flex;
        flex-direction: column;
        gap: 4px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-2);
        padding: 6px 9px;
        font-size: 13px;
        transition: border-color 120ms ease, background 120ms ease;
      }
      .dbmcp-item:hover {
        border-color: var(--dsw-alias-border-l2);
      }
      .dbmcp-item-row {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
      }
      .dbmcp-grip {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 18px;
        height: 26px;
        flex: 0 0 18px;
        padding: 0;
        border: none;
        background: transparent;
        cursor: grab;
        user-select: none;
        border-radius: 4px;
      }
      .dbmcp-grip-dots {
        display: block;
        width: 12px;
        height: 15px;
        background-image: radial-gradient(circle, currentColor 1.5px, transparent 1.6px);
        background-size: 6px 5px;
        background-position: 0 0;
        background-repeat: repeat;
        color: var(--dsw-alias-label-secondary);
        opacity: 0.45;
      }
      .dbmcp-grip:hover .dbmcp-grip-dots {
        opacity: 0.85;
      }
      .dbmcp-grip:active {
        cursor: grabbing;
      }
      .dbmcp-kind-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        flex: 0 0 26px;
        margin-top: 1px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1);
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary);
        font-size: 10px;
        font-weight: 650;
        line-height: 1;
        letter-spacing: 0.03em;
        text-transform: uppercase;
        overflow: hidden;
      }
      .dbmcp-item.is-failed {
        border-color: var(--dsw-alias-state-error-primary);
        border-left-width: 3px;
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-layer-2));
      }
      .dbmcp-item-failure {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-fail-tri {
        flex: 0 0 auto;
        font-size: 13px;
        line-height: 1;
      }
      .dbmcp-fail-text {
        flex: 1 1 260px;
        min-width: 0;
        font-size: 12px;
        overflow-wrap: anywhere;
      }
      /* The strip that carries the MCP state, the counts and the filter chips.
         It is the first thing under the tabs, so it gets the page's one tinted
         surface: a bordered box the same weight as a card just read as another
         card and pushed the list down without saying anything. It carries no
         bottom margin of its own — the grid gap already separates it from the
         list, and the two together left a dead band under the strip. */
      .dbmcp-status {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 10px 12px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 3%, var(--dsw-alias-bg-layer-1));
      }
      .dbmcp-status-row {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 12px;
        min-height: 24px;
      }
      .dbmcp-status-row.is-filters {
        gap: 12px;
      }
      .dbmcp-stats {
        display: inline-flex;
        align-items: center;
        /* The counters wrap instead of growing: with several failing sources the
           names used to push the pill past the card's right edge and out of the
           page. Each counter keeps its own line intact. */
        flex-wrap: wrap;
        min-width: 0;
        max-width: 100%;
        gap: 12px;
        padding: 2px 10px;
        border-radius: 999px;
        color: var(--dsw-alias-label-secondary);
        font-variant-numeric: tabular-nums;
      }
      .dbmcp-stat {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        max-width: 100%;
        white-space: nowrap;
      }
      /* Only the failure counter carries free text, so only it is allowed to
         break. Clipping it with an ellipsis would hide which sources are down. */
      .dbmcp-stat.is-error {
        white-space: normal;
        overflow-wrap: anywhere;
      }
      .dbmcp-stat::before {
        content: none;
      }
      .dbmcp-stat.is-ok::before,
      .dbmcp-stat.is-error::before {
        content: '';
        width: 6px;
        height: 6px;
        flex: 0 0 6px;
        border-radius: 50%;
        background: currentColor;
      }
      .dbmcp-stat.is-ok {
        color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-stat.is-error {
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-stat-sep {
        width: 1px;
        height: 11px;
        background: var(--dsw-alias-border-l2);
      }
      .dbmcp-status-spacer {
        flex: 1 1 auto;
      }
      /* The global write switch lives in the list card's title row, right after
         the group form. It is a decision about these sources, so it sits with
         them rather than in the diagnostics page. */
      .dbmcp-list-write {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex: 0 0 auto;
        margin-left: 4px;
      }
      .dbmcp-list-write-label {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        white-space: nowrap;
      }
      .dbmcp-status-label {
        font-weight: 600;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-status-sep {
        width: 1px;
        height: 12px;
        background: var(--dsw-alias-border-l2);
      }
      .dbmcp-status-dot {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-status-dot::before {
        content: '';
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: currentColor;
      }
      .dbmcp-status-dot.is-ok {
        color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-status-dot.is-error {
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-chips {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }
      .dbmcp-chip-icon {
        font-size: 12px;
        line-height: 1;
      }
      .dbmcp-chip {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 999px;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font-family: inherit;
        font-size: 12px;
        padding: 4px 13px;
        cursor: pointer;
        transition: color 120ms ease, border-color 120ms ease, background 120ms ease;
      }
      .dbmcp-chip:hover {
        color: var(--dsw-alias-label-primary);
        border-color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-chip.is-active {
        background: var(--dsw-alias-label-primary);
        border-color: var(--dsw-alias-label-primary);
        color: var(--dbmcp-recess, var(--dsw-alias-bg-base));
      }
      .dbmcp-chip.is-warn {
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
        border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent);
      }
      .dbmcp-chip.is-warn.is-active {
        background: var(--dsw-alias-state-error-primary);
        border-color: var(--dsw-alias-state-error-primary);
        color: var(--dbmcp-recess, var(--dsw-alias-bg-base));
      }
      .dbmcp-chip-count {
        opacity: 0.7;
      }
      .dbmcp-status-search {
        flex: 0 0 auto;
        width: 300px;
        max-width: 100%;
      }
      .dbmcp-status-search .dbmcp-input {
        width: 100%;
      }
      .dbmcp-item.is-selected {
        border-color: var(--dsw-alias-brand-primary);
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-item-pick {
        display: flex;
        align-items: center;
        padding-top: 2px;
        cursor: pointer;
      }
      .dbmcp-item-pick input {
        width: 14px;
        height: 14px;
        accent-color: var(--dsw-alias-brand-primary);
        cursor: pointer;
      }
      .dbmcp-groups {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .dbmcp-group {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .dbmcp-group-head {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 0 2px;
      }
      .dbmcp-group-name {
        font-size: 12px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary);
        letter-spacing: 0.02em;
      }
      .dbmcp-card-head > .dbmcp-pill {
        margin-left: auto;
      }
      .dbmcp-list-head {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        /* The list scrolls under its own toolbar: the title, group box, write
           switch and fold controls stay pinned at the top of the page. The
           opaque layer and the hairline keep the rows from reading through it. */
        position: sticky;
        top: 0;
        z-index: 4;
        margin: -8px 0 8px;
        padding: 8px 0 4px;
        background: var(--dsw-alias-bg-layer-1);
        box-shadow: 0 1px 0 var(--dsw-alias-border-l1);
      }
      .dbmcp-list-head .dbmcp-card-title {
        margin-right: 4px;
        font-size: 13px;
        font-weight: 650;
      }
      .dbmcp-list-spacer {
        flex: 1 1 auto;
      }
      .dbmcp-fold {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 14px;
        height: 18px;
        flex: 0 0 14px;
        padding: 0;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
      }
      .dbmcp-fold::before {
        content: '';
        display: block;
        width: 0;
        height: 0;
        border-style: solid;
        border-width: 4.5px 0 4.5px 6.5px;
        border-color: transparent transparent transparent currentColor;
        transition: transform 130ms ease;
      }
      .dbmcp-fold:hover {
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-fold.is-open::before {
        transform: rotate(90deg);
      }
      .dbmcp-card-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-left: 4px;
      }
      .dbmcp-group-actions {
        display: flex;
        align-items: center;
        gap: 4px;
        margin-left: auto;
      }
      .dbmcp-group-edit {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: 0 1 auto;
      }
      .dbmcp-group-edit .dbmcp-input {
        width: 170px;
      }
      .dbmcp-group-edit .dbmcp-btn,
      .dbmcp-item-rename .dbmcp-btn {
        flex: 0 0 auto;
        white-space: nowrap;
        padding: 3px 10px;
      }
      .dbmcp-group.is-over {
        outline: 1px dashed var(--dsw-alias-brand-primary);
        outline-offset: 3px;
        border-radius: 6px;
      }
      .dbmcp-item.is-dragging {
        opacity: 0.55;
      }
      /* A checked block drags as one; the tint tells the user the whole block
         is in hand, not just the row under the cursor. */
      .dbmcp-list.is-dragging-block .dbmcp-item.is-dragging {
        opacity: 0.7;
        border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent);
      }
      .dbmcp-item.is-drop-before {
        box-shadow: 0 -2px 0 0 var(--dsw-alias-brand-primary);
      }
      .dbmcp-item.is-drop-after {
        box-shadow: 0 2px 0 0 var(--dsw-alias-brand-primary);
      }
      .dbmcp-item.is-taken {
        opacity: 0.6;
      }
      .dbmcp-item {
        cursor: default;
      }
      .dbmcp-item.is-selected {
        cursor: default;
      }
      .dbmcp-group-create {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .dbmcp-group-create .dbmcp-input {
        width: 170px;
        max-width: 220px;
      }
      .dbmcp-group-pick {
        width: 14px;
        height: 14px;
        accent-color: var(--dsw-alias-brand-primary);
        cursor: pointer;
      }
      .dbmcp-bulk {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        margin-bottom: 6px;
        padding: 4px 8px;
        border: 1px solid var(--dsw-alias-brand-primary);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-bulk-count {
        font-size: 12px;
        font-weight: 600;
        color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-bulk-group {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: 1 1 220px;
        min-width: 220px;
      }
      .dbmcp-bulk-group .dbmcp-input {
        flex: 1 1 auto;
        min-width: 120px;
      }
      .dbmcp-bulk .dbmcp-btn {
        flex: 0 0 auto;
        white-space: nowrap;
      }
      .dbmcp-item-main {
        min-width: 0;
        flex: 1 1 auto;
      }
      .dbmcp-item-name {
        display: flex;
        align-items: center;
        gap: 8px;
        font-weight: 600;
        flex-wrap: wrap;
      }
      .dbmcp-item-meta {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        min-width: 0;
        margin-top: 3px;
      }
      .dbmcp-item-target {
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        word-break: break-all;
        margin-top: 2px;
      }
      .dbmcp-item-meta > .dbmcp-item-target {
        margin-top: 0;
      }
      /* The copy button of a row whose reason could not be mapped shares the line
         with that reason: the text wraps, the button never does, so a long JDBC
         URL inside the message cannot push the action out of the card. */
      .dbmcp-item-reason {
        display: flex;
        align-items: flex-start;
        gap: 8px;
      }
      .dbmcp-item-reason-text {
        flex: 1 1 auto;
        min-width: 0;
      }
      .dbmcp-item-reason .dbmcp-btn {
        flex: 0 0 auto;
        white-space: nowrap;
      }
      .dbmcp-item-name > .is-renamable,
      .dbmcp-group-name.is-renamable {
        cursor: text;
      }
      .dbmcp-item-rename {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .dbmcp-item-rename .dbmcp-input {
        flex: 0 0 200px;
        width: 200px;
      }
      .dbmcp-import-rename-btn {
        flex: 0 0 auto;
        white-space: nowrap;
      }
      .dbmcp-import-rename-note {
        margin-top: 4px;
      }
      .dbmcp-item-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        justify-content: flex-end;
        /* The buttons keep their size and the name gives way instead: letting
           this box shrink broke the four of them across two lines whenever a
           row carried a long identifier. */
        flex: 0 0 auto;
      }
      /* Narrow rows wrap: the name takes the first line, the four actions drop to
         a second one and start from the left. It has to live here, after the rules
         it overrides — a query above them loses on source order. */
      @container (max-width: 520px) {
        .dbmcp-item-row {
          flex-wrap: wrap;
          /* space-between would strand the checkbox and the badge at the far
             edge, a whole row away from the name they belong to. */
          justify-content: flex-start;
        }
        .dbmcp-item-actions {
          width: 100%;
          justify-content: flex-start;
          padding-left: 2px;
        }
      }
      .dbmcp-probe {
        margin-top: 6px;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-probe.is-ok {
        color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-probe.is-error {
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      /* A notice is the panel's voice, so it is tinted: a plain bordered box the
         same colour as everything else was easy to read past. */
      .dbmcp-notice {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-left: 3px solid var(--dsw-alias-state-success-primary);
        border-radius: 10px;
        padding: 9px 12px;
        margin-bottom: 12px;
        font-size: 13px;
        line-height: 1.5;
        background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 7%, var(--dsw-alias-bg-layer-2));
      }
      .dbmcp-notice.is-error {
        border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, var(--dsw-alias-border-l1));
        border-left-color: var(--dsw-alias-state-error-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-layer-2));
      }
      /* The one widening waiting for its typed word. Drawn as its own card, not
         as a modal: it sits where the click happened, and it has to be answered
         before the request is sent. */
      .dbmcp-danger {
        display: flex;
        flex-direction: column;
        gap: 10px;
        border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, var(--dsw-alias-border-l1));
        border-left: 3px solid var(--dsw-alias-state-warn-primary);
        border-radius: 10px;
        padding: 12px 14px;
        margin-bottom: 12px;
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, var(--dsw-alias-bg-layer-2));
      }
      .dbmcp-danger-head {
        font-weight: 600;
        font-size: 13px;
      }
      .dbmcp-danger p {
        margin: 0;
      }
      .dbmcp-danger-word {
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-size: 13px;
      }
      .dbmcp-danger-word code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 5px;
        padding: 1px 5px;
      }
      .dbmcp-danger-actions {
        display: flex;
        gap: 8px;
      }
      /* Stored-configuration errors, shown as the page opens. Tinted like a
         notice but with its own list, because one broken source is one line. */
      .dbmcp-problems {
        border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, var(--dsw-alias-border-l1));
        border-left: 3px solid var(--dsw-alias-state-error-primary);
        border-radius: 10px;
        padding: 10px 12px;
        margin-bottom: 12px;
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, var(--dsw-alias-bg-layer-2));
      }
      .dbmcp-problems-head {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 13px;
        line-height: 1.5;
      }
      .dbmcp-problems-title {
        font-weight: 600;
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-problems-list {
        list-style: none;
        margin: 8px 0 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .dbmcp-problem {
        display: flex;
        align-items: baseline;
        gap: 8px;
        font-size: 13px;
        line-height: 1.5;
      }
      .dbmcp-problem-where {
        flex: 0 0 auto;
        appearance: none;
        border: 0;
        background: none;
        padding: 0;
        font: inherit;
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
        cursor: pointer;
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      /* A problem with no source cannot be fixed by opening one, so its label is
         a span, not a button. It keeps the red so it still reads as the subject
         of the sentence, but it must not offer a pointer or an underline: both
         promise a click that this page cannot honour. */
      .dbmcp-problem-where.is-plain {
        cursor: default;
        text-decoration: none;
      }
      .dbmcp-problem-text {
        color: var(--dsw-alias-label-secondary);
        min-width: 0;
      }
      .dbmcp-form {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
        gap: 12px 16px;
        align-items: start;
        font-size: 13px;
      }
      .dbmcp-form.is-compact {
        grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
        gap: 14px 18px;
        max-width: 860px;
      }
      .dbmcp-form.is-compact .dbmcp-paste .dbmcp-check {
        flex: none;
        white-space: nowrap;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-form.is-page {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 100%;
        max-width: none;
        box-sizing: border-box;
        font-size: 13px;
        /* The panel is a sidebar, so its width is the form's width — not the
           viewport's. Two- and three-column rows are declared below and folded
           back to one column by the query at the end of this block. */
        container-type: inline-size;
      }
      .dbmcp-form-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }
      .dbmcp-form-section.is-two,
      .dbmcp-form-section.is-three {
        display: grid;
        gap: 16px;
        align-items: start;
      }
      .dbmcp-form-section.is-two {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .dbmcp-form-section.is-three {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
      .dbmcp-form-cell {
        display: flex;
        flex-direction: column;
        gap: 6px;
        min-width: 0;
      }
      .dbmcp-form-head {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 20px;
      }
      .dbmcp-form-head .dbmcp-check {
        margin-left: auto;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-form-label {
        color: var(--dsw-alias-label-primary);
        font-size: 13px;
        font-weight: 500;
      }
      .dbmcp-form-note {
        display: flex;
        align-items: flex-start;
        gap: 6px;
        margin: 0;
        font-size: 12px;
        line-height: 1.5;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-form-mark {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 14px;
        height: 14px;
        margin-top: 1px;
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 50%;
        font-size: 9px;
        font-style: normal;
        line-height: 1;
        text-transform: lowercase;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-tag {
        margin-left: auto;
        border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent);
        border-radius: 6px;
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);
        color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary));
        font-size: 11px;
        line-height: 1;
        padding: 4px 8px;
        white-space: nowrap;
      }
      .dbmcp-form.is-page .dbmcp-input,
      .dbmcp-form.is-page .dbmcp-select {
        padding: 8px 10px;
      }
      .dbmcp-form.is-page .dbmcp-input::placeholder {
        color: var(--dsw-alias-label-secondary);
        opacity: 0.75;
      }
      .dbmcp-form-inner {
        display: flex;
        flex-direction: column;
        gap: 18px;
        padding: 2px 2px 0;
      }
      .dbmcp-advanced.is-page {
        background: transparent;
        padding: 0;
      }
      .dbmcp-advanced.is-page > summary {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 12px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        font-size: 13px;
        transition: border-color 120ms ease, background 120ms ease;
      }
      .dbmcp-advanced.is-page > summary:hover {
        border-color: var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-advanced.is-page[open] > summary {
        margin-bottom: 16px;
      }
      .dbmcp-advanced-title {
        color: var(--dsw-alias-label-primary);
        font-weight: 500;
      }
      .dbmcp-advanced-hint {
        margin-left: auto;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        font-weight: 400;
      }
      .dbmcp-readonly {
        display: flex;
        flex-direction: column;
        gap: 4px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 12px;
        background: var(--dsw-alias-bg-layer-2);
        padding: 14px 16px;
      }
      .dbmcp-readonly .dbmcp-check {
        font-size: 13px;
      }
      .dbmcp-readonly .dbmcp-hint {
        padding-left: 24px;
      }
      /* The DDL switch in the source form. It used to live inside a bordered
         policy block with the writable-schemas field; that field is gone, so the
         switch keeps the same box as the read-only block for visual weight. */
      .dbmcp-policy {
        display: flex;
        align-items: center;
        gap: 8px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 12px;
        background: var(--dsw-alias-bg-layer-2);
        padding: 14px 16px;
      }
      .dbmcp-help {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 14px;
        height: 14px;
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 50%;
        font-size: 9px;
        line-height: 1;
        color: var(--dsw-alias-label-secondary);
        cursor: help;
      }
      .dbmcp-btn.is-save {
        min-width: 104px;
        padding: 8px 18px;
      }
      .dbmcp-form-foot-hint {
        margin-left: auto;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-cell {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      /* The Share card is a stack of short blocks: a picker, a schema field, a
         mode field and a button row. Without a body gap their edges met — the
         label of the next field sat on the control above it, so two fields read
         as one broken control. The children drop their own paragraph margins
         inside the column, because those would double the gap and, in a cell,
         put the hint that explains one input nearer the next input than to the
         input it is about. */
      .dbmcp-card.is-share {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .dbmcp-card.is-share > * {
        margin: 0;
      }
      .dbmcp-card.is-share > .dbmcp-cell {
        gap: 6px;
      }
      .dbmcp-card.is-share > .dbmcp-cell > .dbmcp-hint {
        margin: 0;
      }
      .dbmcp-cell.dbmcp-wide {
        grid-column: 1 / -1;
      }
      .dbmcp-label {
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 1.4;
      }
      .dbmcp-paste {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .dbmcp-paste .dbmcp-input {
        flex: 1 1 auto;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
      }
      .dbmcp-parse {
        flex: none;
        font-size: 12px;
        white-space: nowrap;
      }
      .dbmcp-parse.is-ok {
        color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-parse.is-bad {
        color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-advanced {
        grid-column: 1 / -1;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-2);
        padding: 10px 14px 14px;
      }
      .dbmcp-advanced > summary {
        cursor: pointer;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        padding: 2px 0;
      }
      .dbmcp-advanced > summary:hover {
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-advanced[open] > summary {
        margin-bottom: 10px;
      }
      .dbmcp-input,
      .dbmcp-select {
        width: 100%;
        box-sizing: border-box;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        padding: 6px 9px;
        transition: border-color 120ms ease, box-shadow 120ms ease;
      }
      .dbmcp-input:hover:not(:disabled),
      .dbmcp-select:hover:not(:disabled) {
        border-color: var(--dsw-alias-border-l2);
      }
      /* A focus ring, not just a colour change: the border alone disappeared
         among the other borders on a form this dense. */
      .dbmcp-input:focus,
      .dbmcp-select:focus {
        outline: none;
        border-color: var(--dsw-alias-brand-primary);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent);
      }
      .dbmcp-input.is-invalid {
        border-color: var(--dsw-alias-state-error-primary);
      }
      .dbmcp-input.is-invalid:focus {
        border-color: var(--dsw-alias-state-error-primary);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent);
      }
      /* A SQL box is the one input here that is read as code, not as a word:
         it needs room for several lines and a column-aligned font, so wraps
         land where the writer put them. Everything else about it is the base
         input rule above. */
      .dbmcp-sql-text {
        min-height: 132px;
        resize: vertical;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12.5px;
        line-height: 1.6;
        tab-size: 2;
        white-space: pre-wrap;
        overflow: auto;
      }
      /* The completion hangs under the box rather than floating at the caret:
         measuring the caret needs a hidden mirror element, and a list pinned to
         the box is read the same way and never lands off-screen. */
      .dbmcp-sql-box {
        position: relative;
      }
      .dbmcp-sql-suggest {
        position: absolute;
        left: 0;
        right: 0;
        top: 100%;
        z-index: 30;
        margin-top: 4px;
        max-height: 220px;
        overflow: auto;
        padding: 4px;
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 8px;
        background: var(--dsw-alias-bg-layer-2);
        box-shadow: 0 8px 24px color-mix(in srgb, #000 22%, transparent);
      }
      .dbmcp-sql-suggest-list {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .dbmcp-sql-suggest-item {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        padding: 3px 8px;
        border-radius: 6px;
        font-size: 12.5px;
        cursor: pointer;
      }
      .dbmcp-sql-suggest-item.is-active {
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent);
      }
      .dbmcp-sql-suggest-name {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      }
      .dbmcp-sql-suggest-note {
        margin: 4px 8px;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      /* The reason a column read failed, when the server gave one. Muted and
         truncated, because it is the detail beside the sentence and not a second
         sentence: the note names the table, this says why. */
      .dbmcp-sql-suggest-why {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        opacity: 0.75;
        font-size: 11.5px;
      }
      /* The SQL page draws two kinds of table — the merged answer and, when no
         merge could be built, one per source — and they are the same table seen
         twice: same columns, same rows, same job. One rule covers both so a
         reader cannot tell which one they are looking at by how it is styled;
         the values are the trace table's, because these are the panel's data
         tables and should not read as a second, differently-set kind. */
      .dbmcp-sql-table,
      .dbmcp-sql-own-table {
        width: 100%;
        border-collapse: collapse;
        margin-top: 6px;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
      }
      .dbmcp-sql-table th,
      .dbmcp-sql-table td,
      .dbmcp-sql-own-table th,
      .dbmcp-sql-own-table td,
      .dbmcp-sql-headtable th {
        text-align: left;
        padding: 3px 8px;
        border-bottom: 1px solid var(--dsw-alias-border-l1);
        white-space: nowrap;
      }
      .dbmcp-sql-table th,
      .dbmcp-sql-own-table th,
      .dbmcp-sql-headtable th {
        font-weight: 600;
        color: var(--dsw-alias-label-secondary);
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
      }
      /* A result is as wide as the statement asked for, and the card is not
         going to grow to fit it: a select-all over a wide table would push the
         rightmost columns off the panel edge. The wrapper itself never scrolls
         sideways — the rows and the header live in two clips with one bar
         between them — so it only rounds the corners. */
      .dbmcp-sql-tablewrap {
        border-radius: 10px;
      }
      /* The header clip. It holds the header table, never scrolls up, and its
         margin is set by the script to the body's vertical-scrollbar width, so
         its client width equals the body's viewport width. The clip does scroll
         sideways (overflow hidden still accepts a scrollLeft), driven by the
         bar below it, and it is what makes position: sticky on the pinned
         header cell resolve to this box. */
      .dbmcp-sql-headwrap {
        overflow: hidden;
        border-radius: 10px 10px 0 0;
      }
      /* A header that sorts says so with the cursor and with the arrow. Neither
         is a query — the rows are already here and the browser reorders them. */
      .dbmcp-sql-headtable {
        width: 100%;
        border-collapse: collapse;
        table-layout: fixed;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
      }
      .dbmcp-sql-headtable th {
        overflow: hidden;
        text-overflow: ellipsis;
      }
      /* The one horizontal scrollbar of a result table, directly under its
         header. Its spacer is as wide as the body table; the browser draws the
         native bar under that spacer and the script keeps the header clip and
         the body scroller on the same offset as this bar. */
      .dbmcp-sql-hscroll {
        overflow-x: auto;
        overflow-y: hidden;
        line-height: 0;
      }
      .dbmcp-sql-hscroll-in {
        height: 1px;
      }
      /* The rows. Its own horizontal bar is hidden (the bar above is the only
         one), while its vertical bar is what the header's gutter reserves. */
      .dbmcp-sql-scroll {
        overflow-x: hidden;
        overflow-y: auto;
        max-height: 520px;
        border-radius: 0 0 10px 10px;
      }
      /* The provenance column stays pinned at the left edge while the rest of
         a wide row scrolls under it. A sticky cell needs an opaque background:
         the theme's layer tokens can be translucent over a wallpaper, so the
         pin uses the recess the theme code derives as the canvas flattened
         against the floor. The inset shadow draws the seam the pin crosses. */
      .dbmcp-sql-table .dbmcp-sql-pin,
      .dbmcp-sql-headtable .dbmcp-sql-pin {
        position: sticky;
        left: 0;
      }
      .dbmcp-sql-table .dbmcp-sql-pin {
        z-index: 2;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        box-shadow: inset -1px 0 0 var(--dsw-alias-border-l1);
      }
      .dbmcp-sql-headtable th.dbmcp-sql-pin {
        z-index: 3;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        box-shadow: inset -1px 0 0 var(--dsw-alias-border-l1);
      }
      /* The back-to-top button floats out once the reader has scrolled past a
         screen of rows; it sits over the corner of the panel, not in the flow. */
      .dbmcp-sql-top {
        position: fixed;
        right: 22px;
        bottom: 26px;
        z-index: 20;
        padding: 5px 11px;
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 999px;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        color: var(--dsw-alias-label-primary);
        font-size: 11.5px;
        line-height: 1.4;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
        cursor: pointer;
      }
      .dbmcp-sql-top:hover {
        border-color: var(--dsw-alias-brand-primary);
        color: var(--dsw-alias-brand-primary);
      }
      .dbmcp-sql-top:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: 1px;
      }
      /* One source, one answer, one block. The cards used to sit flush against
         each other with no edge of their own, so the second source's id read as
         a continuation of the first source's row count. A reader comparing two
         shards needs to see where one ends. */
      .dbmcp-sql-source {
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        padding: 8px 10px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-sql-source + .dbmcp-sql-source {
        margin-top: 6px;
      }
      .dbmcp-sql-source.is-error {
        border-color: var(--dsw-alias-state-error-primary);
      }
      /* A folded card is a single line: the fold arrow, the id and the headline
         count. It keeps the border, so a list of folded answers still reads as a
         list of separate sources rather than a single block of text. */
      .dbmcp-sql-source.is-folded {
        padding-top: 5px;
        padding-bottom: 5px;
      }
      .dbmcp-sql-source.is-folded .dbmcp-inline {
        align-items: center;
      }
      .dbmcp-sql-source > .dbmcp-inline > .dbmcp-fold {
        margin-right: 2px;
      }
      /* A header that sorts says so with the cursor and with the arrow. Neither
         is a query — the rows are already here and the browser reorders them. */
      .dbmcp-sql-table th.dbmcp-sql-sort,
      .dbmcp-sql-headtable th.dbmcp-sql-sort {
        cursor: pointer;
        user-select: none;
      }
      .dbmcp-sql-sort .dbmcp-sql-arrow {
        margin-left: 4px;
        font-size: 10px;
        color: color-mix(in srgb, var(--dsw-alias-brand-primary) 62%, var(--dsw-alias-label-primary));
      }
      /* A header takes focus because it answers Enter and Space, so it has to
         show where the focus is: the arrow moves with a sort, not with a tab. */
      .dbmcp-sql-sort:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: 1px;
      }
      /* One search field above the table, not one box under every header. A
         per-column box sat under each name and, being a full-width field in a
         table cell, stretched every column to a third of the card: four columns
         of empty inputs, and a row of table pushed off the bottom. A field the
         width of its own placeholder reads as what it is. */
      .dbmcp-sql-search {
        margin: 6px 0 0;
      }
      /* The source picker takes the same field: one box that narrows a list the
         page cannot shrink, and the same 220px so the two searches read as one
         habit rather than two controls that happen to look alike. */
      .dbmcp-sql-pick-search {
        margin: 4px 0 2px;
      }
      .dbmcp-pick-group-head {
        padding: 2px 4px 0;
      }
      /* The SQL picker is the Data sources card list, not the one-line export
         picker: keep the card's own padding and row gap. */
      .dbmcp-sql-pick-list .dbmcp-item {
        padding: 6px 9px;
      }
      .dbmcp-sql-search .dbmcp-sql-filter,
      .dbmcp-sql-pick-search .dbmcp-sql-pick-find {
        width: 220px;
        max-width: 100%;
        box-sizing: border-box;
        padding: 3px 8px;
        font-size: 11.5px;
      }
      .dbmcp-sql-filter:focus-visible,
      .dbmcp-sql-pick-find:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: 1px;
      }
      /* Five tints, five aliases: the panel has no sixth hue, and a literal hex
         would stop following the theme. The dot carries the colour and the id
         carries the identity, so a repeated tint costs nothing. */
      .dbmcp-src-1 { color: var(--dsw-alias-brand-primary); }
      .dbmcp-src-2 { color: var(--dsw-alias-state-success-primary); }
      .dbmcp-src-3 { color: var(--dsw-alias-state-warn-primary); }
      .dbmcp-src-4 { color: var(--dsw-alias-state-error-primary); }
      .dbmcp-src-5 { color: var(--dsw-alias-state-idle-primary); }
      .dbmcp-src-tag {
        display: inline-flex;
        align-items: center;
        white-space: nowrap;
      }
      .dbmcp-src-dot {
        display: inline-block;
        width: 7px;
        height: 7px;
        margin-right: 5px;
        border-radius: 50%;
        background: currentColor;
      }
      .dbmcp-share-preview {
        margin-top: 12px;
        padding: 10px 12px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-share-preview .dbmcp-label {
        margin-top: 6px;
      }
      /* The export picker: rows read as one line each, and the target can be
         long, so it takes the remaining width and truncates rather than
         wrapping the row into three lines. */
      .dbmcp-pick-list .dbmcp-item {
        padding: 4px 8px;
      }
      .dbmcp-pick-list .dbmcp-item-pick {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .dbmcp-pick-list .dbmcp-item-pick > .dbmcp-hint {
        margin-left: auto;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 55%;
      }
      .dbmcp-hint {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        line-height: 1.4;
      }
      /* Why each table was not read. A plain list, indented enough to read as a
         detail of the line above it rather than a second paragraph. */
      .dbmcp-share-reasons {
        margin: 4px 0 0;
        padding-left: 18px;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        line-height: 1.5;
      }
      /* The tools list is the one switch on this page that an outside client
         never feels, so it says so where the switch is rather than only in the
         safety page. A hanging rule keeps it readable as a caveat. */
      .dbmcp-hint.is-scope {
        margin: 8px 0 10px;
        padding-left: 8px;
        border-left: 2px solid var(--dsw-alias-border-l2);
      }
      .dbmcp-check {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
      }
      .dbmcp-form-foot {
        grid-column: 1 / -1;
        display: flex;
        align-items: center;
        gap: 10px;
        margin-top: 12px;
      }
      .dbmcp-scan {
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .dbmcp-scan-file {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        word-break: break-all;
      }
      /* DBeaver's Navigator folders, in its own order: a named folder is a
         heading with its own pick box, and nesting is a quiet guide line so
         the connection cards stay the loudest thing in the tree. */
      .dbmcp-scan-tree {
        display: flex;
        flex-direction: column;
        gap: 12px;
        min-width: 0;
        margin-top: 10px;
      }
      .dbmcp-scan-folder {
        display: flex;
        flex-direction: column;
        gap: 6px;
        min-width: 0;
      }
      .dbmcp-import-folder-head {
        min-width: 0;
        padding: 1px 2px;
      }
      .dbmcp-import-folder-head .dbmcp-group-pick {
        flex: 0 0 14px;
        margin: 0;
      }
      .dbmcp-import-folder-head .dbmcp-group-pick:disabled {
        cursor: default;
        opacity: 0.45;
      }
      .dbmcp-import-folder-head .dbmcp-group-name {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .dbmcp-import-folder-head .dbmcp-hint {
        margin-left: auto;
        flex: 0 0 auto;
        font-variant-numeric: tabular-nums;
      }
      .dbmcp-scan-folder-body {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
        margin-left: 7px;
        padding-left: 12px;
        border-left: 1px solid var(--dsw-alias-border-l1);
      }
      .dbmcp-scan-bar {
        position: sticky;
        top: 0;
        z-index: 2;
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        margin: 0 0 14px;
        padding: 10px 12px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dbmcp-scan-bar .dbmcp-input {
        flex: 1 1 240px;
        min-width: 180px;
      }
      .dbmcp-scan-bar .dbmcp-btn {
        margin-left: auto;
        flex: 0 0 auto;
      }
      /* The select-all box belongs to the bar, not to the rows: it sits first in
         the reading order of the actions and dims out when the filter leaves
         nothing that could be picked. */
      .dbmcp-scan-all {
        flex: 0 0 auto;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        user-select: none;
      }
      .dbmcp-scan-all.is-off,
      .dbmcp-scan-all:has(input:disabled) {
        cursor: default;
        opacity: 0.55;
      }
      .dbmcp-scan-all .dbmcp-hint {
        font-variant-numeric: tabular-nums;
      }
      /* Relation graph — page A. An edge is one claim about a join, so the row
         is a small card rather than a table line: the join path, the evidence
         under it, and the buttons the current status allows. */
      .dbmcp-edge-toolbar {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        margin: 10px 0 4px;
      }
      .dbmcp-edge-toolbar .dbmcp-select {
        width: auto;
        min-width: 140px;
        flex: 0 0 auto;
      }
      /* The schema picker only appears once a source turned out to hold several,
         and it is narrower than the source one: the source name is what the eye
         scans for, the schema is the answer to a question the panel just asked. */
      .dbmcp-edge-toolbar .dbmcp-schema-pick {
        min-width: 110px;
        max-width: 160px;
      }
      /* The search box narrows the rows without touching the counts, so it sits
         in the toolbar next to them, where the eye already is. */
      .dbmcp-graph-search {
        flex: 1 1 200px;
        min-width: 140px;
      }
      .dbmcp-graph-search .dbmcp-input {
        width: 100%;
      }
      .dbmcp-edge-filters {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      .dbmcp-filter {
        border: 1px solid transparent;
        border-radius: 999px;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font: inherit;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        padding: 3px 10px;
        cursor: pointer;
        transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
      }
      .dbmcp-filter:hover {
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-bg-layer-2);
      }
      .dbmcp-filter.is-on {
        color: var(--dsw-alias-label-primary);
        border-color: var(--dsw-alias-border-l1);
        background: var(--dsw-alias-bg-layer-2);
      }
      /* Two edges to a row once the panel is wide enough; one when it is not. */
      .dbmcp-edges {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
        gap: 8px;
        margin-top: 10px;
        align-items: start;
      }
      .dbmcp-edge {
        border: 1px solid var(--dsw-alias-border-l1);
        border-left-width: 3px;
        border-radius: 10px;
        padding: 9px 11px;
        background: var(--dsw-alias-bg-layer-2);
      }
      /* The left border is the status, so a list of edges reads at a glance. */
      .dbmcp-edge.is-pending {
        border-left-color: var(--dsw-alias-state-warn-primary);
      }
      .dbmcp-edge.is-confirmed {
        border-left-color: var(--dsw-alias-state-idle-primary);
      }
      .dbmcp-edge.is-trusted {
        border-left-color: var(--dsw-alias-state-success-primary);
      }
      .dbmcp-edge.is-stale,
      .dbmcp-edge.is-rejected {
        border-left-color: var(--dsw-alias-state-error-primary);
      }
      /* The row a link or the scene page jumped to: a ring, not a colour of its own,
         so it cannot be mistaken for a status. */
      .dbmcp-edge.is-focus {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: 2px;
      }
      .dbmcp-edge-head {
        display: flex;
        align-items: center;
        gap: 8px;
        justify-content: space-between;
      }
      .dbmcp-edge-path {
        font-size: 13px;
        color: var(--dsw-alias-label-primary);
        word-break: break-all;
      }
      .dbmcp-edge-arrow {
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-edge-chip {
        flex: 0 0 auto;
        text-transform: lowercase;
      }
      .dbmcp-edge-chip.is-pending {
        border-color: var(--dsw-alias-state-warn-primary);
        color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-edge-chip.is-confirmed {
        border-color: var(--dsw-alias-state-idle-primary);
        color: color-mix(in srgb, var(--dsw-alias-state-idle-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-edge-chip.is-trusted {
        border-color: var(--dsw-alias-state-success-primary);
        color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-edge-chip.is-stale,
      .dbmcp-edge-chip.is-rejected {
        border-color: var(--dsw-alias-state-error-primary);
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-edge-meta {
        margin: 4px 0 0;
        font-variant-numeric: tabular-nums;
      }
      /* Where a scanned join was read. Long mapper paths wrap instead of pushing
         the row wider than the page. */
      .dbmcp-edge-places {
        margin: 2px 0 0;
        overflow-wrap: anywhere;
      }
      .dbmcp-edge-place code {
        font-size: 11px;
      }
      .dbmcp-edge-when {
        margin: 2px 0 0;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-edge-why {
        margin: 4px 0 0;
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-edge-error {
        margin: 6px 0 0;
        color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-edge-actions {
        margin-top: 8px;
        flex-wrap: wrap;
      }
      .dbmcp-edge-form {
        margin-top: 8px;
        padding: 8px 10px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
      }
      .dbmcp-edge-form.is-new {
        margin: 10px 0 0;
      }
      .dbmcp-edge-form .dbmcp-input {
        margin-bottom: 6px;
      }
      .dbmcp-edge-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
      }
      .dbmcp-edge-record {
        margin-top: 8px;
        padding-top: 6px;
        border-top: 1px solid var(--dsw-alias-border-l1);
      }
      .dbmcp-edge-history {
        list-style: none;
        margin: 4px 0 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-edge-history code {
        font-variant-numeric: tabular-nums;
      }

      /* Page B — the trace result. A step is the same shape as an edge row so the
         two pages read alike; the numbered marker is the walk order, which is the
         one thing the edge row cannot show. */
      .dbmcp-trace-form {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin: 4px 0 8px;
      }
      .dbmcp-trace-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: 8px;
        align-items: end;
      }
      .dbmcp-trace-reads {
        gap: 4px;
      }
      /* One row per business stage. Strong stages are a flat grid, a stage the
         walk missed is greyed out, and a nested stage is indented. */}
      .dbmcp-stage-view {
        display: flex;
        flex-direction: column;
        gap: 4px;
        margin: 8px 0;
      }
      .dbmcp-stage-row {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 6px 8px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 4px;
      }
      /* Paragraphs inside a row sit on the row's own 2px rhythm: a
         browser-default margin would turn a weak hint into a tall banner
         with three lines floating apart. */
      .dbmcp-stage-row p {
        margin: 0;
      }
      .dbmcp-stage-row.is-nested {
        margin-left: 16px;
      }
      .dbmcp-stage-row.is-missed {
        opacity: 0.6;
      }
      /* A weak row is evidence, not a step: dashed on the left, and it never
         borrows the strong row's border. An unfinished row is tinted instead of
         greyed — "the query ran out of time" is not the same as "no rows". */
      .dbmcp-stage-row.is-weak {
        border-style: dashed;
        border-left-width: 3px;
      }
      .dbmcp-stage-row.is-incomplete {
        border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-border-l1));
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent);
      }
      /* A stage waiting on a scan decision is tinted like an unfinished one,
         but keeps its rows: the reader can still see what a cheaper column read. */
      .dbmcp-stage-row.is-pending {
        border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-border-l1));
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent);
      }
      .dbmcp-stage-warning {
        color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-stage-weakrule {
        font-size: 11px;
      }
      .dbmcp-stage-main {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 8px;
      }
      .dbmcp-stage-name {
        font-weight: 600;
      }
      .dbmcp-stage-locate,
      .dbmcp-stage-count,
      .dbmcp-stage-status,
      .dbmcp-stage-amount,
      .dbmcp-stage-time {
        font-size: 11px;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-stage-feedback,
      .dbmcp-stage-more {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      .dbmcp-stage-morebtn {
        cursor: pointer;
        padding: 0 4px;
      }
      .dbmcp-stage-other {
        margin-top: 8px;
      }
      /* A loose match is a hint, so its box stops where its words stop: a
         full-width dashed band reads like a step that failed. */
      .dbmcp-stage-weak {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 4px;
        max-width: 100%;
      }
      .dbmcp-stage-weak .dbmcp-stage-row {
        max-width: 100%;
      }
      .dbmcp-trace-summary {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 6px 0;
      }
      .dbmcp-trace-save {
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        margin: 2px 0;
      }
      /* The list of steps that need a decision. It reads as a form, not a banner:
         one row per target, each with its own tick. */
      .dbmcp-trace-confirm {
        background: var(--dsw-alias-bg-layer-2);
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 6px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin: 6px 0;
        padding: 8px 10px;
      }
      .dbmcp-trace-confirm-list {
        display: flex;
        flex-direction: column;
        gap: 4px;
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .dbmcp-trace-confirm-row {
        align-items: center;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .dbmcp-trace-confirm-row .dbmcp-cell {
        align-items: center;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .dbmcp-scene-costly-list {
        display: flex;
        flex-direction: column;
        gap: 3px;
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .dbmcp-scene-costly-list li {
        align-items: baseline;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .dbmcp-trace-scene-form {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: 8px;
        align-items: end;
        margin: 4px 0 2px;
      }
      /* The two field cells sit in the grid; the warning and the two buttons
         take the full width so the form reads top-down in a narrow panel. */
      .dbmcp-trace-scene-form > p,
      .dbmcp-trace-scene-form > .dbmcp-inline {
        grid-column: 1 / -1;
      }
      .dbmcp-trace-cut {
        color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-label-primary));
        border-color: var(--dsw-alias-state-warn-primary);
      }
      .dbmcp-trace-judge {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 4px;
      }
      .dbmcp-trace-reasons {
        flex-wrap: wrap;
        row-gap: 4px;
      }
      .dbmcp-trace-aside {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin-top: 10px;
        padding-top: 8px;
        border-top: 1px solid var(--dsw-alias-border-l1);
      }
      .dbmcp-trace-pending {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }

      /* The overview strip: the same walk as the tree below, but with the shape
         as the subject. One column per depth, so "how deep did this go, and where
         did it fan out" is answered before reading a single row. */
      .dbmcp-trace-overview {
        margin-top: 10px;
        padding: 8px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-2);
      }
      /* The picture keeps its own size and scrolls, so zooming never squeezes a
         label: the browser scrolls a canvas instead of re-wrapping text. */
      .dbmcp-trace-scroll {
        overflow: auto;
        max-height: 460px;
      }
      .dbmcp-trace-zoom {
        display: flex;
        align-items: center;
        gap: 4px;
        justify-content: flex-end;
        margin-bottom: 6px;
      }
      .dbmcp-trace-zoom-value {
        min-width: 48px;
        font-variant-numeric: tabular-nums;
      }
      .dbmcp-ov-svg {
        display: block;
        /* A box or a label is a pointer target; zooming out must not turn a click
           into a mis-click on the neighbour. */
        min-width: 1px;
      }
      .dbmcp-ov-head {
        font-size: 10px;
        fill: var(--dsw-alias-label-secondary);
        font-variant-numeric: tabular-nums;
      }
      .dbmcp-ov-link {
        fill: none;
        stroke: var(--dsw-alias-border-l1);
        stroke-width: 1.2;
      }
      .dbmcp-ov-link.is-pending {
        stroke: var(--dsw-alias-state-warn-primary);
        stroke-dasharray: 4 3;
      }
      .dbmcp-ov-link.is-stale {
        stroke: var(--dsw-alias-state-error-primary);
      }
      .dbmcp-ov-link.is-rejected {
        stroke: var(--dsw-alias-state-error-primary);
        stroke-dasharray: 2 3;
      }
      .dbmcp-ov-edge-label {
        font-size: 10px;
        fill: var(--dsw-alias-label-secondary);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        /* A halo of the card colour, so a label crossing its own curve stays
           readable instead of merging with it. */
        paint-order: stroke;
        stroke: var(--dsw-alias-bg-layer-2);
        stroke-width: 3px;
        stroke-linejoin: round;
      }
      .dbmcp-ov-hit {
        cursor: pointer;
      }
      .dbmcp-ov-hit:focus-visible .dbmcp-ov-node {
        stroke: var(--dsw-alias-brand-primary);
        stroke-width: 2;
      }
      .dbmcp-ov-node {
        fill: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        stroke: var(--dsw-alias-border-l1);
        stroke-width: 1;
      }
      .dbmcp-ov-node.is-pending {
        stroke: var(--dsw-alias-state-warn-primary);
        stroke-dasharray: 3 2;
      }
      .dbmcp-ov-node.is-stale {
        stroke: var(--dsw-alias-state-error-primary);
      }
      .dbmcp-ov-node.is-rejected {
        stroke: var(--dsw-alias-state-error-primary);
        stroke-dasharray: 2 2;
      }
      .dbmcp-ov-node.is-focus {
        stroke: var(--dsw-alias-brand-primary);
        stroke-width: 2;
      }
      .dbmcp-ov-text {
        font-size: 12px;
        fill: var(--dsw-alias-label-primary);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .dbmcp-ov-sub {
        font-size: 10px;
        fill: var(--dsw-alias-label-secondary);
        font-variant-numeric: tabular-nums;
      }

      /* The step that was picked in the graph. There is no second tree under the
         graph: the picture carries the shape, and this card carries the values. */
      .dbmcp-trace-detail {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 10px;
      }
      .dbmcp-trace-node {
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-2);
        padding: 8px 10px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .dbmcp-trace-node.is-stale {
        border-color: var(--dsw-alias-state-error-primary);
      }
      .dbmcp-trace-node.is-pending {
        border-style: dashed;
        border-color: var(--dsw-alias-state-warn-primary);
      }
      .dbmcp-trace-node.is-focus {
        border-color: var(--dsw-alias-brand-primary);
        box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary) inset;
      }
      .dbmcp-trace-node-head {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .dbmcp-trace-mark {
        flex: 0 0 auto;
        min-width: 30px;
        text-align: center;
        font-size: 11px;
        line-height: 18px;
        padding: 0 5px;
        border-radius: 999px;
        color: var(--dsw-alias-label-secondary);
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
        border: 1px solid var(--dsw-alias-border-l1);
        font-variant-numeric: tabular-nums;
      }
      .dbmcp-trace-name {
        font-size: 13px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary);
      }
      .dbmcp-trace-edge {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        margin: 0;
      }
      .dbmcp-trace-arrow {
        flex: 0 0 auto;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-trace-edge code {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
        word-break: break-all;
      }
      .dbmcp-trace-values {
        margin: 0;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
        color: var(--dsw-alias-label-primary);
        word-break: break-all;
      }
      .dbmcp-trace-note {
        margin: 0;
        font-size: 12px;
      }
      .dbmcp-trace-more {
        margin-top: 2px;
        flex-wrap: wrap;
        row-gap: 4px;
      }
      .dbmcp-trace-table {
        width: 100%;
        border-collapse: collapse;
        margin-top: 6px;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
      }
      .dbmcp-trace-table th,
      .dbmcp-trace-table td {
        text-align: left;
        padding: 3px 8px;
        border-bottom: 1px solid var(--dsw-alias-border-l1);
        white-space: nowrap;
      }
      .dbmcp-trace-table th {
        font-weight: 600;
        color: var(--dsw-alias-label-secondary);
        background: var(--dbmcp-recess, var(--dsw-alias-bg-base));
      }
      .dbmcp-trace-table th.is-bound,
      .dbmcp-trace-table td.is-bound {
        color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary));
        background: var(--dsw-alias-bg-layer-2);
      }
      .dbmcp-trace-candidates {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        padding: 6px 0;
      }
      /* The "why this column" tail inside a candidate chip. It is the second
         thing the reader wants after the column name, so it stays on the same
         line and only recedes in weight — dimmer than the name, not tiny. */
      .dbmcp-trace-candidate-why {
        opacity: 0.72;
        font-weight: 400;
      }
      .dbmcp-trace-tools {
        flex-wrap: wrap;
        row-gap: 4px;
      }
      .dbmcp-trace-dirs {
        gap: 4px;
      }
      .dbmcp-trace-outside {
        border: 1px dashed var(--dsw-alias-border-l1);
        border-radius: 10px;
        padding: 8px 10px;
        margin-top: 6px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .dbmcp-trace-legend {
        margin: 10px 0 0;
        padding-top: 8px;
        border-top: 1px solid var(--dsw-alias-border-l1);
        font-size: 12px;
      }
      .dbmcp-edge-chip.is-scene {
        border-color: var(--dsw-alias-brand-primary);
        color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary));
      }
      .dbmcp-edge-chip.is-outside {
        border-style: dashed;
        color: var(--dsw-alias-label-secondary);
      }

      /* Narrow sidebar: two- and three-column rows have no room to sit side by
         side, and before this query they simply ran past the right edge — the
         labels and inputs on the right were cut off with no scrollbar to say
         so. Fold them to one column instead. */
      @container (max-width: 560px) {
        .dbmcp-form-section.is-two,
        .dbmcp-form-section.is-three {
          grid-template-columns: minmax(0, 1fr);
        }
        .dbmcp-edge-grid {
          grid-template-columns: minmax(0, 1fr);
        }
        .dbmcp-trace-grid {
          grid-template-columns: minmax(0, 1fr);
        }
        .dbmcp-form-head {
          flex-wrap: wrap;
          row-gap: 4px;
        }
        /* A narrow panel does not need a second scroller inside the page: the
           rows grow with the page instead of in a 520px window of their own,
           and the floating button keeps the corner without covering text. */
        .dbmcp-sql-scroll {
          max-height: none;
        }
        .dbmcp-sql-top {
          right: 12px;
          bottom: 16px;
        }
      }
    `
