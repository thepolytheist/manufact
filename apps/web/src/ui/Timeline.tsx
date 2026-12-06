import { type KeyboardEvent, useEffect, useState } from 'react';
import { bridge } from '../state/bridge';
import { useApp } from '../state/store';
import { formatClock } from './format';
import { nudge } from './scrub';

/**
 * The replay scrubber: the recorded run from its start to its head. Drag (or use the arrow keys)
 * and let go to go there; the worker restores the nearest snapshot and re-runs up to that tick.
 * Behind the head the run is replaying: play, pause and speed don't change the recording, and any
 * other change branches the run there. "Live" goes back to the head.
 */
export function Timeline() {
	const clock = useApp((s) => s.clock);
	const ready = useApp((s) => s.ready);
	const stopped = useApp((s) => s.stopped);
	/** Where the thumb is while being dragged, before the seek is sent. */
	const [drag, setDrag] = useState<number | null>(null);
	/** The last seek sent, until the worker reports it: keys pressed meanwhile move on from it. */
	const [sent, setSent] = useState<number | null>(null);
	useEffect(() => {
		if (sent !== null && clock.seekTarget === sent) setSent(null);
	}, [sent, clock.seekTarget]);
	// A new run (a load, or a replay imported) drops any seek still pending in the old one: the
	// worker has dropped it too, so it would never be reported and the thumb would stay there.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when `ready` changes, by design.
	useEffect(() => {
		setDrag(null);
		setSent(null);
	}, [ready]);
	if (!ready || stopped) return null;
	const { tickMs } = ready;
	const minute = Math.max(1, Math.round(60_000 / tickMs));
	const head = Math.max(clock.head, Math.floor(clock.tick));
	const at = drag ?? sent ?? clock.seekTarget ?? Math.floor(clock.tick);
	const seek = (tick: number) => {
		setDrag(null);
		setSent(tick);
		bridge().send({ type: 'seek', tick });
	};
	const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
		const to = nudge(at, e.key, head, minute);
		if (to === null) return;
		e.preventDefault();
		seek(to);
	};
	const time = (tick: number) => formatClock(tick, tickMs).replace(/^Day 1 · /, '');
	return (
		<fieldset className="scrubber" aria-label="Replay">
			<span className="scrubber-label">Recorded</span>
			<input
				type="range"
				min={0}
				max={head}
				step={1}
				value={Math.min(at, head)}
				aria-label="Replay position"
				aria-valuetext={formatClock(at, tickMs)}
				onChange={(e) => setDrag(Number(e.target.value))}
				onPointerUp={(e) => seek(Number((e.target as HTMLInputElement).value))}
				onKeyDown={onKey}
				data-testid="scrubber"
			/>
			<span className="scrubber-time">
				{time(at)} / {time(head)}
			</span>
			{clock.seekTarget !== null ? (
				<span className="scrubber-tag" role="status">
					Seeking to {time(clock.seekTarget)}…
				</span>
			) : clock.replaying ? (
				<>
					<span className="scrubber-tag" title="Play, pause and speed replay the recording; any other change branches the run here">
						Replay · a change here branches the run
					</span>
					<button type="button" onClick={() => seek(head)} title="Go to the end of the recording and carry on live">
						Live ⏭
					</button>
				</>
			) : null}
		</fieldset>
	);
}
