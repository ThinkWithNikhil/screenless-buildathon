import { defineComponent, useFormName, useIsStreaming, useStateField } from "@openuidev/react-lang";
import { ArrowLeft, ArrowRight, Check, Pencil } from "lucide-react";
import { useContext, useId, useLayoutEffect, useRef } from "react";
import { AnswerContext, HostContext } from "../screen/context";
import { planField, planMessage, planSchema, restoreDraft, type Plan } from "./plan-state";

function Planner({ plan }: { plan: Plan }) {
  const host = useContext(HostContext);
  const source = useContext(AnswerContext);
  const name = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const sending = useRef(false);
  const field = planField(plan);
  // OpenUI applies initialState after mount. Seed its field from the checked
  // snapshot so a reopened review doesn't flash the first question.
  const saved = source?.state?.[field];
  const initial = saved && typeof saved === "object" && "value" in saved ? saved.value : undefined;
  const { value, setValue } = useStateField(field, restoreDraft(plan, initial));
  const { step, picks } = restoreDraft(plan, value);
  const question = plan.questions[step];
  const complete = picks.every(choice => choice !== null);
  const blocked = !host || !source || host.covered || host.workspace.busy || host.workspace.loading ||
    !host.workspace.board.some(item => item.id === source.id);

  function choose(index: number) {
    if (!blocked && question?.options[index])
      setValue({ step, picks: picks.map((pick, i) => i === step ? index : pick) });
  }
  function move(to: number) {
    if (blocked || to === step || to < 0 || to > picks.length || picks.slice(0, to).includes(null)) return;
    moved.current = true;
    setValue({ step: to, picks });
  }
  function advance() {
    move(complete ? picks.length : step + 1);
  }
  function submit() {
    if (blocked || sending.current || !host || !source) return;
    const message = planMessage(plan, value);
    if (!message) return;
    sending.current = true;
    host.send(message, source);
  }

  useLayoutEffect(() => {
    if (moved.current) heading.current?.focus();
    moved.current = false;
  }, [step]);
  useLayoutEffect(() => {
    const element = heading.current;
    // Also release the lock after a synchronous validation error. In that
    // case the host rerenders with an error and never enters the busy state.
    if (!blocked) sending.current = false;
    if (blocked || !host || !source || !element || element.closest("[hidden],[inert]")) return;
    // Speech can edit one visible question. Never guess between forms.
    if (element.closest("[data-card]")?.querySelectorAll(".sl-plan").length !== 1) return;
    return host.bindActions(`form:${source.id}`, JSON.stringify([field, step, picks]), {
      previousQuestion: step ? () => move(step - 1) : undefined,
      ...(question && {
        option1: () => choose(0), option2: () => choose(1),
        option3: question.options.length > 2 ? () => choose(2) : undefined,
        option4: question.options.length > 3 ? () => choose(3) : undefined,
        nextQuestion: advance, reviewChoices: complete ? advance : undefined,
      }),
    });
  });

  return <section className="sl-plan" aria-label={plan.title}>
    <div className="sl-plan-title">
      <bdi>{plan.title}</bdi>
      <span>{question ? (step + 1) + " / " + picks.length : "Review"}</span>
    </div>
    <div className="sl-plan-progress" aria-hidden>
      {picks.map((pick, i) => <i key={i} data-active={step === i} data-filled={pick !== null}/>)}
    </div>
    <div className="sl-plan-page" key={step}>
      <h3 id={name} ref={heading} tabIndex={-1}>
        {question ? <bdi>{question.label}</bdi> : "Check your choices"}
      </h3>
      {question ? <fieldset disabled={blocked} aria-labelledby={name}
        data-compact={question.options.every(option => option.length <= 12)}>
        {question.options.map((option, index) => {
          const selected = picks[step] === index;
          return <label key={index} data-selected={selected}>
            <input type="radio" name={name} autoComplete="off" value={index} checked={selected}
              onChange={() => choose(index)}/>
            <span aria-hidden>{selected ? <Check size={14} strokeWidth={2.5}/> : index + 1}</span>
            <bdi>{option}</bdi>
          </label>;
        })}
      </fieldset> : <div className="sl-plan-review">
        {plan.questions.map(({ label, options }, i) =>
          <button type="button" key={i} disabled={blocked} onClick={() => move(i)}>
            <span className="sl-sr">Edit </span>
            <bdi>{label}</bdi><bdi>{options[picks[i]!]}</bdi>
            <Pencil size={14} aria-hidden/>
          </button>)}
      </div>}
    </div>
    <div className="sl-plan-actions">
      {question && step > 0 ? <button type="button" disabled={blocked} onClick={() => move(step - 1)}>
        <ArrowLeft size={16} aria-hidden/> Back
      </button> : <small>{!question ? "Sends choices to Screenless" : picks[step] === null
        ? "Say “Option two”" : complete ? "Say “Review choices”" : "Say “Next question”"}</small>}
      {question ? <button key="next" type="button" disabled={blocked || picks[step] === null} onClick={advance}>
        {complete || step === picks.length - 1 ? "Review" : "Next"} <ArrowRight size={16} aria-hidden/>
      </button> : <button key="send" type="button" disabled={blocked}
        onClick={event => { if (event.detail < 2) submit(); }}>
        Update card <ArrowRight size={16} aria-hidden/>
      </button>}
    </div>
  </section>;
}

export const PlanForm = defineComponent({
  name: "PlanForm",
  description: "One interactive planning card. Use a short title and 2–4 public preference questions, each with 2–4 distinct short options. One choice per step. No personal or sensitive data, URLs, actions or extra buttons. Review and update are built in.",
  props: planSchema,
  component: function PlanCard({ props }) {
    const streaming = useIsStreaming();
    const nested = useFormName();
    if (streaming) {
      const title = planSchema.shape.title.safeParse(props.title);
      return title.success ? <h3 dir="auto">{title.data}</h3> : null;
    }
    const result = planSchema.safeParse(props);
    return !nested && result.success ? <Planner plan={result.data}/> :
      <p role="status">These choices couldn’t open. Ask for a simpler plan.</p>;
  },
});
