import { FEATURES, type PanelProps } from "./registry";

/** Renders every feature panel registered for this entity and position. */
export function FeaturePanels({ where, className, ...props }: PanelProps & { where: "main" | "rail"; className?: string }) {
  const list = FEATURES.flatMap((f) => f.panels ?? []).filter((p) => p.where === where && p.entity.includes(props.entity));
  return <>{list.map(({ Component }, i) => <div key={i} className={`empty:hidden ${className ?? ""}`}><Component {...props} /></div>)}</>;
}
