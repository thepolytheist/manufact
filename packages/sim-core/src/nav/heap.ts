/** A binary min-heap. Ties break by insertion order, so the result never depends on engine details. */
export class MinHeap<T> {
	private readonly items: { key: number; seq: number; value: T }[] = [];
	private seq = 0;

	get size(): number {
		return this.items.length;
	}

	push(key: number, value: T): void {
		const items = this.items;
		items.push({ key, seq: this.seq++, value });
		for (let i = items.length - 1; i > 0; ) {
			const parent = (i - 1) >> 1;
			if (!this.less(i, parent)) break;
			this.swap(i, parent);
			i = parent;
		}
	}

	pop(): T | undefined {
		const items = this.items;
		if (items.length === 0) return undefined;
		const top = items[0] as { value: T };
		const last = items.pop() as (typeof items)[number];
		if (items.length > 0) {
			items[0] = last;
			for (let i = 0; ; ) {
				const l = 2 * i + 1;
				const r = l + 1;
				let m = i;
				if (l < items.length && this.less(l, m)) m = l;
				if (r < items.length && this.less(r, m)) m = r;
				if (m === i) break;
				this.swap(i, m);
				i = m;
			}
		}
		return top.value;
	}

	private less(a: number, b: number): boolean {
		const x = this.items[a] as { key: number; seq: number };
		const y = this.items[b] as { key: number; seq: number };
		return x.key < y.key || (x.key === y.key && x.seq < y.seq);
	}

	private swap(a: number, b: number): void {
		const t = this.items[a] as (typeof this.items)[number];
		this.items[a] = this.items[b] as (typeof this.items)[number];
		this.items[b] = t;
	}
}
