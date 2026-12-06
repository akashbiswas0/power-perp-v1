"use client";

import { AlertCircleIcon } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

type Props = { name: string; children: ReactNode };
type State = { error: Error | null };

/** Keeps one panel's failure (e.g. an SDK throw while accounts reload) from blanking the page. */
export class PanelBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[${this.props.name}]`, error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-3">
          <p className="flex items-center gap-2 text-sm font-medium">
            <AlertCircleIcon className="size-4 text-destructive" aria-hidden="true" />
            The {this.props.name} panel hit an error
          </p>
          <p className="text-xs text-muted-foreground">{this.state.error.message}</p>
          <Button variant="secondary" className="h-10" onClick={() => this.setState({ error: null })}>
            Reload panel
          </Button>
        </CardContent>
      </Card>
    );
  }
}
