# UI-fix manifest

Canonical, reusable method for fixing a UI screen. Origin:
`GLJ-JT/open-ui-agent` `rules/ui-fix-manifest.md` (this file, plain
language) and `rules/ui-fix-manifest.json` (machine-readable packet
schema, sector routing, designer brief, referee checklist, gates,
evaluation protocol). Runtime slice:
`site/functions/_lib/ui-fix-manifest.mjs`. One origin; copies are
generated or labelled copies, never hand-maintained rivals.
Manifest version 1.1.0. Standard rules 35 and 36 point here.

## The one-sentence version

Analysis supplies the judgement, a designer designs from the dense
packet, a referee checks afterwards. Never let the analysis prescribe
the layout, and never ask a design skill to invent the workflow.

## Attribution: three parts, always

1. **Joe / Open analysis supplies product judgement.** User, job,
   mental model, the decision the screen must support, workflow order,
   evidence, honesty limits. This is the part no borrowed skill knows.
2. **The designer model infers the design.** Focal point, sequence,
   composition, what to delete, which visualisation technique answers
   each section's question.
3. **A design skill supplies visual grammar.** Craft discipline for a
   dashboard, taste and art direction for a landing page, type and
   target discipline for mobile. Grammar, not judgement.

A result that looks effortless usually had all three. Credit and
blame go to the right part: if the focal point is wrong, the packet
or the designer failed; if the hierarchy is unreadable, the grammar
failed; if the numbers lie, the referee failed.

## Where to break the loop: peak density

The densest point of the pipeline is after inventory, blind brief and
synthesis/keep-fix, before the repair brief compresses everything
into builder mechanics. There the system holds exact labels and
values, the blinded user/job, ideal outcome, predicted gaze,
keep/fix, brand character and honesty limits at once.

Break there. Build the dense packet. Hand the packet to the designer
stage. A designer handed a compressed, already-decided brief can only
decorate decisions taken elsewhere; a designer handed the packet
makes a real design decision.

## The dense packet

Contains facts and judgement only:

- Submitted scope and viewport (desktop judged as desktop, mobile as
  mobile; unsubmitted screens are not judged or invented).
- Inventory: exact labels and values by region, chart/table counts,
  palette/brand character, unread regions marked unread.
- Blind brief with per-claim confidence: user, job, biggest interest,
  current step, desired next step, business goal. Inventory wins over
  brief where they contradict.
- Mental model: who opens this, in what moment, deciding what, in
  which question order.
- The decision and next action; ideal outcome (now vs ideal, never
  swapped); keep and fix named by exact inventory labels.
- Data definitions: label, period, denominator, owner for every
  number. Sample data labelled sample.
- Honesty limits and missing inputs, named, not papered over.

The packet must **not** prescribe cards, bento grids, chart types,
containers, layout or gate-shaped aesthetics. The one exception is a
factual product constraint (a real platform pattern, a legal layout,
a fixed frame size). `prescribed_solution` is null by design; the
previous arrangement is not handed over as a template.

## Sector routing: parallel, after inventory

Classify once, after inventory. Sectors are parallel, never
sub-sectors of each other:

- **Dashboard / workbench.** Designer discipline is craft: subtraction,
  decision sentence first, rates before counts where the decision is
  a rate, direct labels, grey lightness reading order, weight budget
  400/500 with one 600 figure, colour only for alarm or action, no
  container tax, no report copy baked into the UI.
- **Landing / marketing.** Different workflow, different purpose:
  capture traffic attention, create desire, earn trust, convert a
  stranger. Packet fields: traffic source/intent, first-3-seconds
  hook, category, status-quo enemy, transformation/desire,
  fear/doubt, proof, offer terms, brand character, visual asset,
  scroll sequence one question per section. Missing stays unknown.
  Attention audit first; sequence hook, category, transformation,
  fear answered, proof beside claim, offer at the action. One
  art-direction route chosen by traffic intent and committed to:
  cold/social colour-field, problem-aware editorial,
  premium/referral minimal with a stronger device. Colour field,
  oversized type and asymmetry allowed; slop budgets stay. Mobile
  hero holds hook, category, primary and fear visual. Illustrative
  label before sample details. Nav Sign up never solid beside a
  hero primary. Creativity dials are deterministic from traffic
  intent and product risk: variance, brand temperature, type scale,
  colour-field share, asymmetry, visual scale, motion. Allowed
  moves and banned average SaaS patterns are listed in the brief;
  one memorable device from the subject material is required and
  declared with hook and fear visual in an HTML comment. Buyer
  mental model and product understanding gaps (segment, identity,
  fear, category, integrations, activation friction, price, proof,
  traffic) are flagged unknown; upstream generic brief/synthesis
  usually cannot supply them, and polish never invents them.
  Round2 evidence: dials work, premium only works with the forced
  subject device, mobile display type obeys the dial floor, and a
  placeholder brand stays a placeholder, never renamed. Tone risk
  in a device is referee judgement, not a deterministic gate.
  Never greyscale, never workbench, never polish over
  unsubstantiated proof.
- **Mobile app.** Type floor, tap targets, density that fits the
  submitted viewport, one primary action, sequence by user task.
  Mobile landing gets landing plus mobile discipline.
- **Form / checkout.** Visible labels, one primary submit, error
  beside the field, price and terms visible at the action.
- **Question.** Answer plainly; there is no screen to redesign.

Joe rules and honesty win every conflict with a borrowed skill.

## Designer stage

Blinded to the previous layout, previous repair and the referee
gates. Informed by the packet. Rules of the stage:

- Subtraction before styling. Delete containers, legends, eyebrows,
  repeated labels and competing focal points before adding anything.
- Decision sentence first. One focal point, one primary action;
  everything else demoted or removed.
- Sequence by the user's questions and actionability, not by data
  availability or equal boxes. Least actionable never loudest.
- Direct labels on the element they describe. Colour only where it
  means alarm, action or a real state. Hierarchy by size, spacing and
  text lightness before weight or fill.
- No nested mini-boxes, no glow or coloured shadow, no tick list or
  small print stacked under the primary action, no invented proof,
  thresholds, baselines or trends. Unread stays unread.

### Visualisation is a decision gate, per section

Question first, then technique. Test alternatives when the choice is
genuinely open, and record the tradeoff:

- Part-whole (fixed of rejected, dissatisfied of all): proportion bar
  on a shared track; a small slice in a donut needs a legend and
  hides the alarm.
- A queue to rank (learnings by category): ranked horizontal bars,
  length equals the decision quantity, not a share that makes 1 of 3
  look like 3 of 11.
- Volume plus mix over days (pass/fail/escalate): stacked columns
  with totals; 100% stacked loses volume, separate lines lose the
  whole.
- Discrete days: daily columns compare days honestly. An area line
  implies continuity between days that daily counts do not have;
  either can win, but the implication is chosen deliberately, values
  labelled directly, and a user direction overrides the test winner.

## Referee after design

Open UI gates and rescore run after the designer, checking truth,
completeness against inventory, contrast in every state, dead
interactions, grid and alignment, scope/viewport fidelity, and
rendered craft at the submitted viewport with neighbouring states
walked. Font must actually load: Jakarta embedded or self-hosted and
verified as a loaded FontFace with the computed family;
`document.fonts.check` alone is not proof, fallback returns true too.

Gates must not flatten branding or taste, and must never force a
greyscale landing. A gate that can only pass by making the design
bland is itself a defect. Repair loop maximum 2 iterations; human
approval before anything is applied; lessons are promoted by a human
only, after frozen-case evaluation.

## Honest evaluation

- Self-scores are direction, not proof. Blinded runs score their own
  before-state differently, so compare after-states and choices, not
  deltas. Close scores are ties.
- The rendered screenshot and the user's eye outrank any score. A
  repair that reads as slop has failed, whatever it scored.
- To attribute a gain, run the ablation: raw data plus skill only,
  raw data plus brief only, raw data plus both. Same input, isolated
  contexts, label outputs after scoring.

## Worked examples

**Admin dashboard (sample counts, labelled sample).** Packet: sole
operator, ten-second glance; 98 users, 186 audits, 17 dissatisfied
(9.1%), 54 fixed of 90 rejected, verdicts 71/90/25, 12 candidate
learnings waiting. Designer, blinded to the previous bento layout,
opened with the decision sentence, sequenced unhappy, repair loop,
week context, learnings, used flat hairline rows instead of cards,
and spent colour only on the waiting decision and the dissatisfaction
alarm. Lesson: the workflow came from the packet, the composition
from the designer, the calm hierarchy from craft grammar. Honest
loss: desktop ran long, learnings below the fold.

**Duebird landing (illustrative sample).** Three-route test
2027-01-02: colour-field won cold traffic attention, editorial won
trust, minimal was cleanest and weakest. Codified workflow chooses
route by traffic intent instead of blending. Packet: freelancers
embarrassed to chase late invoices; benefit half of the headline was
the weakest text on the page; unlabelled dashboard numbers; trial
with no post-trial price. Designer at peak density chose one idea,
the letter does the chasing: full brand field, benefit line
strongest, the sample reminder at full scale answering the real
doubt, terms in the button label, missing price flagged not hidden
in small print. Taste as a final polish step on an already-decided
page produced an assembled composition; taste designing from the
packet produced a decision. Honest losses: full-field colour is a
bet, two light masses can compete, unresolved packet gaps stay
unresolved.

## Applying it to a new screen

1. Inventory exactly; mark unread. Write the blind brief separately.
2. Synthesise: mental model, decision, ideal outcome, keep/fix.
3. Classify the sector. Build the dense packet; check
   `prescribed_solution` is null.
4. Designer stage from the packet only, sector discipline applied.
5. Referee: gates, rescore, rendered screenshot with font verified.
6. Human approves before applying. Feedback becomes a candidate
   lesson, never a silent rule change.
