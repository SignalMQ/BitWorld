import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export function Markdown({ text }: { text: string }) {
  return <div className="markdown">
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
      a: ({ href, children }) => href
        ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
        : <span>{children}</span>,
      img: ({ src, alt }) => src && src.startsWith('/') && !src.startsWith('//')
        ? <img src={src} alt={alt || ''} loading="lazy" />
        : src ? <a href={src} target="_blank" rel="noopener noreferrer">{alt || 'Изображение'} ↗</a>
        : <span>{alt || 'Изображение'}</span>,
    }}>{text}</ReactMarkdown>
  </div>;
}
