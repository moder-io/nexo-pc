import { useEffect, useRef } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { errorText } from './api';

type Event = { type: 'output'; data: string } | { type: 'end'; code: number | null };
export type TerminalStatus = 'opening' | 'open' | 'closed';

export function TerminalPane({ tab, profile, active, onStatus }: {
  tab: number; profile: string; active: boolean; onStatus: (tab: number, status: TerminalStatus) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal>(null);
  const fitRef = useRef<() => void>(() => {});
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const terminal = new Terminal({
      fontFamily: '"DejaVu Sans Mono", monospace', fontSize: 14, cursorBlink: true, scrollback: 5000,
      theme: { background: '#0e110e', foreground: '#eaf2e1', cursor: '#d9fc76', selectionBackground: '#3d5232' },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    terminal.textarea?.setAttribute('aria-label', 'Entrada de terminal SSH');
    terminalRef.current = terminal;

    let disposed = false;
    let ended = false;
    let session: string | undefined;
    let queue = Promise.resolve();
    let lastSize = '';
    function safeFit() {
      if (!host?.clientWidth || !host.clientHeight) return;
      const dimensions = fit.proposeDimensions();
      if (dimensions) terminal.resize(Math.min(500, dimensions.cols), Math.min(300, dimensions.rows));
    }
    function syncSize() {
      const { cols, rows } = terminal;
      const size = cols + ':' + rows;
      if (session && !ended && lastSize !== size) {
        lastSize = size;
        void invoke('ssh_resize', { session, cols, rows }).catch(() => undefined);
      }
    }
    fitRef.current = () => { safeFit(); syncSize(); };
    safeFit();
    const observer = new ResizeObserver(fitRef.current);
    observer.observe(host);

    const channel = new Channel<Event>();
    channel.onmessage = event => {
      if (disposed) return;
      if (event.type === 'output') {
        terminal.write(Uint8Array.from(atob(event.data), char => char.charCodeAt(0)));
      } else {
        ended = true;
        onStatus(tab, 'closed');
        terminal.writeln(event.code === null || event.code === 0 ? '\r\n[Sesión cerrada]' : '\r\n[OpenSSH terminó con código ' + event.code + ']');
      }
    };
    void invoke<string>('ssh_open', { id: profile, cols: terminal.cols, rows: terminal.rows, output: channel }).then(id => {
      session = id;
      if (disposed) {
        return invoke('ssh_close', { session: id });
      }
      if (!ended) {
        onStatus(tab, 'open');
        syncSize();
      }
    }).catch(problem => {
      if (disposed) return;
      ended = true;
      onStatus(tab, 'closed');
      terminal.writeln('\r\n[' + errorText(problem) + ']');
    });

    terminal.onData(data => {
      const id = session;
      if (!id || disposed || ended) return;
      queue = queue.then(async () => {
        if (!disposed && !ended) await invoke('ssh_input', { session: id, data });
      }).catch(problem => {
        if (!disposed && !ended) terminal.writeln('\r\n[' + errorText(problem) + ']');
      });
    });

    terminal.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown') return true;
      if (event.key === 'Tab' && event.shiftKey) {
        // Ctrl+Shift+Tab also bypasses the remote shell, to navigate the desktop UI.
        return false;
      }
      if (!event.ctrlKey || !event.shiftKey || !['c', 'v'].includes(event.key.toLowerCase())) return true;
      event.preventDefault();
      if (event.key.toLowerCase() === 'c') {
        const text = terminal.getSelection();
        if (text) void invoke('plugin:clipboard-manager|write_text', { text }).catch(() => undefined);
      } else if (!ended) {
        void invoke<string>('plugin:clipboard-manager|read_text').then(text => {
          if (!disposed && !ended) terminal.paste(text);
        }).catch(() => undefined);
      }
      return false;
    });

    return () => {
      disposed = true;
      observer.disconnect();
      terminal.dispose();
      terminalRef.current = null;
      if (session && !ended) void invoke('ssh_close', { session }).catch(() => undefined);
    };
  }, [onStatus, profile, tab]);

  useEffect(() => {
    if (active) {
      fitRef.current();
      terminalRef.current?.focus();
    }
  }, [active]);

  return <div className="terminal-pane" hidden={!active}><div ref={ref} className="terminal-host" /></div>;
}
