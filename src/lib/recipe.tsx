import { defineComponent, useIsStreaming } from "@openuidev/react-lang";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, CookingPot, UsersRound } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { AnswerContext, HostContext } from "../screen/context";
import { z } from "zod";
import { photoFields, sourcedPhoto } from "./visuals";

const line = (limit: number) => z.string().trim().min(1).max(limit);
const recipe = z.object({
  time: line(44).nullish(),
  servings: line(44).nullish(),
  ingredients: z.array(line(120)).min(1).max(36),
  steps: z.array(line(360)).min(1).max(16),
});

const ingredientsLabel = line(56);
export const Recipe = defineComponent({
  name: "Recipe",
  description: "A cooking guide below the dish Title. Give total time and yield with units or null, measured ingredients and ordered, unnumbered steps. Optional sourced dish photo. Translate ingredientsLabel for other languages.",
  props: recipe.extend({ photo: z.object(photoFields).nullish(), ingredientsLabel: ingredientsLabel.optional() }),
  component: function Guide({ props }) {
    const streaming = useIsStreaming();
    // Never silently drop a step, quantity or temperature. A missing photo is fine.
    const parsed = recipe.safeParse(props);
    if (!parsed.success) return streaming ? null :
      <p role="status">The recipe is incomplete. Ask for the missing ingredients or steps.</p>;
    const { time, servings, ingredients, steps } = parsed.data;
    const label = ingredientsLabel.safeParse(props.ingredientsLabel).data ?? "Ingredients";
    const photo = !streaming && props.photo ? sourcedPhoto(props.photo) : null;
    return <div className="sl-recipe">
      <div className="sl-recipe-layout">
        <div className="sl-recipe-head">
          {photo}
          <div>
            {(time || servings) && <div className="sl-recipe-meta">
              {time && <span><Clock3 size={16} aria-hidden/><bdi>{time}</bdi></span>}
              {servings && <span><UsersRound size={16} aria-hidden/><bdi>{servings}</bdi></span>}
            </div>}
            <details key={JSON.stringify(ingredients)} className="sl-ingredients">
              <summary>
                <CookingPot size={17} aria-hidden/>
                <span dir="auto">{label} <small>{ingredients.length}</small></span>
                <ChevronDown size={16} aria-hidden/>
                <span className="sl-ingredient-preview" dir="auto" aria-hidden>{ingredients.join(" · ")}</span>
              </summary>
              <ul>{ingredients.map((ingredient, i) => <Ingredient key={i} text={ingredient}/>)}</ul>
            </details>
          </div>
        </div>
        <Method key={JSON.stringify(parsed.data)} steps={steps}/>
      </div>
    </div>;
  },
});

// Checkmarks are local reading aids. They survive folding, but should
// never follow an edit that changes the quantities or cooking directions.
function Ingredient({ text }: { text: string }) {
  const [ready, setReady] = useState(false);
  return <li>
    <button type="button" role="checkbox" aria-checked={ready} onClick={() => setReady(!ready)}>
      <span aria-hidden>{ready && <Check size={13} strokeWidth={2.5}/>}</span>
      <bdi>{text}</bdi>
    </button>
  </li>;
}

function Method({ steps }: { steps: string[] }) {
  const host = useContext(HostContext);
  const source = useContext(AnswerContext);
  const method = useRef<HTMLDivElement>(null);
  const [done, setDone] = useState<number[]>([]);
  const [current, select] = useState<number | null>(null);
  const index = current ?? 0;
  function move(to: number) {
    const next = Math.max(0, Math.min(steps.length - 1, to));
    select(next);
    return steps[next];
  }

  useLayoutEffect(() => {
    if (current !== null)
      method.current?.querySelector("[aria-current=step]")?.scrollIntoView?.({ block: "nearest" });
  }, [current]);
  useLayoutEffect(() => {
    const el = method.current;
    if (!host || !source || host.covered || host.workspace.busy || host.workspace.loading ||
        !el || el.closest("[inert],[hidden]")) return;
    // Only the active card can consume a command. Don't guess between guides.
    if (el.closest("[data-card]")?.querySelectorAll(".sl-method,.sl-plan").length !== 1) return;
    return host.bindActions(`form:${source.id}`, JSON.stringify([steps, index]), {
      nextStep: () => move(index + 1), previousStep: () => move(index - 1),
      firstStep: () => move(0), readStep: () => move(index),
    });
  });

  return <div className="sl-cooking" ref={method}>
    {steps.length > 1 && <div className="sl-step-controls">
      <button type="button" aria-label="Previous step" disabled={!index}
        onClick={() => move(index - 1)}><ChevronLeft size={17}/></button>
      <span aria-live="polite">{index + 1} / {steps.length}</span>
      <button type="button" aria-label="Next step" disabled={index === steps.length - 1}
        onClick={() => move(index + 1)}><ChevronRight size={17}/></button>
    </div>}
    <ol className="sl-method" data-tracking={current !== null}>
      {steps.map((step, i) => {
        const complete = done.includes(i);
        return <li key={i} aria-current={index === i ? "step" : undefined}>
          <button type="button" aria-pressed={complete} onClick={() => {
            setDone(list => list.includes(i) ? list.filter(n => n !== i) : [...list, i]);
            if (!complete && i === index && i + 1 < steps.length) move(i + 1);
          }}>
            <span aria-hidden>{complete ? <Check size={15} strokeWidth={2.5}/> : i + 1}</span>
            <bdi>{step}</bdi>
          </button>
        </li>;
      })}
    </ol>
  </div>;
}
