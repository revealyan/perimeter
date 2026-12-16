// <webview> (Electron) в JSX: минимальная типизация — src, partition и события гостевого содержимого.
import 'react';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & { src: string; partition?: string; allowpopups?: string; useragent?: string };
    }
  }
}
