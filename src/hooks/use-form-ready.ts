import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/** Native login submission must wait until React can handle the credentials. */
export function useFormReady() {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
