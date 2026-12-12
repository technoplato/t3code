export interface AllowInteractivePopProps {
  readonly enabled?: boolean;
}

/** No-op outside iOS. */
export function AllowInteractivePop(_props: AllowInteractivePopProps) {
  return null;
}
