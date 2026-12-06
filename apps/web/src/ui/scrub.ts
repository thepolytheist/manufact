/** Where an arrow key moves the scrubber: a sim-minute either way, kept within the recording. */
export function nudge(at: number, key: string, head: number, minute: number): number | null {
	switch (key) {
		case 'ArrowLeft':
		case 'ArrowDown':
			return Math.max(0, at - minute);
		case 'ArrowRight':
		case 'ArrowUp':
			return Math.min(head, at + minute);
		case 'Home':
			return 0;
		case 'End':
			return head;
		default:
			return null;
	}
}
