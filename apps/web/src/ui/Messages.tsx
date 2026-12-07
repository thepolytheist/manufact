import { engineSearch } from '../state/socket';
import { useApp } from '../state/store';

/**
 * Notices (ignored URL parameters) and worker errors, over the scene. While the sim runs in a
 * sidecar, an error offers the way back: the same scenario on this window's Web Worker.
 */
export function Messages() {
	const notice = useApp((s) => s.notice);
	const errors = useApp((s) => s.errors);
	const sidecar = useApp((s) => s.sidecar);
	if (!notice && errors.length === 0) return null;
	return (
		<div className="messages">
			{notice && (
				<div className="notice" role="status">
					{notice}
					<button type="button" className="dismiss" aria-label="Dismiss" onClick={() => useApp.setState({ notice: null })}>
						×
					</button>
				</div>
			)}
			{errors.map((e, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: errors are append-only and may repeat
				<div key={i} className="error" role="alert">
					{e}
				</div>
			))}
			{sidecar && errors.length > 0 && (
				<button
					type="button"
					className="fallback"
					onClick={() => window.location.assign(`${window.location.pathname}${engineSearch(window.location.search, null)}`)}
				>
					Use this window's worker instead
				</button>
			)}
		</div>
	);
}
