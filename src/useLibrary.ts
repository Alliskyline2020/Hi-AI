import { useEffect, useRef, useState } from "react";

type LoadState<T> =
  | { status: "loading"; data?: undefined; error?: undefined }
  | { status: "ready"; data: T; error?: undefined }
  | { status: "error"; data?: undefined; error: string };

export function useLoad<T>(loader: () => Promise<T>, key: string): LoadState<T> {
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const [state, setState] = useState<LoadState<T>>({ status: "loading" });

  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    loaderRef.current().then(
      (data) => {
        if (live) setState({ status: "ready", data });
      },
      (error: unknown) => {
        if (!live) return;
        setState({ status: "error", error: error instanceof Error ? error.message : "没有读到" });
      },
    );
    return () => {
      live = false;
    };
  }, [key]);

  return state;
}

export function useTitle(title: string): void {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
