import { useApp } from '../state/store';

/** Notices (ignored URL parameters) and worker errors, over the scene. */
export function Messages() {
	const notice = useApp((s) => s.notice);
	const errors = useApp((s) => s.errors);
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
		</div>
	);
}
