import { Component, type ReactNode } from "react";
import { kept } from "../rpc/kept.ts";
import { Blank, Button } from "./bits.tsx";

/** When a page can't be drawn, only that page is gone: the left bar and everything that runs stay. `at` = another one starts anew. */
export class Fence extends Component<{ at: unknown; children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  /** Should it be what this device kept, the next try is without it. */
  override componentDidCatch() {
    kept.clear();
  }
  override componentDidUpdate(before: { at: unknown }) {
    if (this.state.broken && before.at !== this.props.at) this.setState({ broken: false });
  }
  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <Blank title="This page can’t be shown">
        <p className="text-quiet">Something on it could not be read. Your chats and your agents are not touched. Try again, or go on with another page.</p>
        <Button onClick={() => this.setState({ broken: false })}>Try again</Button>
      </Blank>
    );
  }
}
