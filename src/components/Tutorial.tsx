import { useLayoutEffect, useRef, useState } from 'react';

const steps = [
  { target: 'guide-shelf', title: '本棚', text: '保存した小説がここに並びます。表紙を選ぶと、前回の位置から読めます。' },
  { target: 'guide-convert', title: '変換を開く', text: '「変換」で、文章や Web ページを縦書きにできます。' },
  { target: 'guide-input', title: '文章か URL を選ぶ', text: 'テキスト欄に文章や HTML を貼り付けます。URL を選ぶと、ページの下見やブックマークができます。' },
  { target: 'guide-output-title', title: '仕上がりを確認する', text: '「縦書き小説に変換する」を押すと右の紙面に本文が並びます。AI 整形を使うかどうかは選べます。' },
  { target: 'guide-actions', title: '読む・保存する', text: '「読む」で紙と夜の色、書体、文字の大きさを選べます。「本棚に保存」で続きから読めるようになります。' },
  { target: 'guide-library-tools', title: '本棚を持ち運ぶ', text: '本棚の小説を ZIP にまとめて書き出せます。別の端末で ZIP を読み込むと、その本棚に追加できます。' },
  { target: 'guide-menu', title: 'ホーム画面に追加', text: 'メニューの「ホーム画面に追加」から Novert を開きやすくできます。端末にある小説はオフラインでも読めます。' },
];

export function Tutorial({ onStep, onClose }: {
  onStep: (step: number) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const callbacks = useRef({ onStep, onClose });
  callbacks.current = { onStep, onClose };
  const step = steps[index];

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useLayoutEffect(() => {
    callbacks.current.onStep(index);
    let frame = requestAnimationFrame(() => {
      const target = document.getElementById(step.target);
      if (!target) return;
      target.scrollIntoView({ block: 'center', behavior: 'instant' });
      frame = requestAnimationFrame(update);
    });
    const update = () => setRect(document.getElementById(step.target)?.getBoundingClientRect() ?? null);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    heading.current?.focus({ preventScroll: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [index, step.target]);

  useLayoutEffect(() => {
    const element = card.current!;
    const position = () => {
      const { width, height } = element.getBoundingClientRect();
      const gap = 12;
      const bottom = window.innerHeight - gap;
      const below = (rect?.bottom ?? 0) + gap;
      const above = (rect?.top ?? 0) - gap - height;
      const top = below + height > bottom && above >= gap ? above : below;
      element.style.top = `${Math.max(gap, Math.min(top, bottom - height))}px`;
      element.style.left = `${Math.max(gap, Math.min(rect?.left ?? gap, window.innerWidth - gap - width))}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    return () => observer.disconnect();
  }, [rect, index]);
  return (
    <dialog role="dialog" ref={dialog} className="tutorial-layer" aria-labelledby="tutorial-title"
      onCancel={event => { event.preventDefault(); callbacks.current.onClose(); }}>
      {rect && <div className="tutorial-highlight" style={{
        top: rect.top - 4, left: rect.left - 4, width: rect.width + 8, height: rect.height + 8,
      }} />}
      <section className="tutorial-card" ref={card}>
        <p className="guide-count" aria-live="polite">{index + 1} / {steps.length}</p>
        <h2 id="tutorial-title" ref={heading} tabIndex={-1}>{step.title}</h2>
        <p>{step.text}</p>
        <div className="tutorial-actions">
          <button onClick={onClose}>スキップ</button>
          <button className="outline-button" disabled={index === 0} onClick={() => setIndex(index - 1)}>戻る</button>
          <button className="primary" onClick={() => index === steps.length - 1 ? onClose() : setIndex(index + 1)}>
            {index === steps.length - 1 ? '完了' : '次へ'}
          </button>
        </div>
      </section>
    </dialog>
  );
}
