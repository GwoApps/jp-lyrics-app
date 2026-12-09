import type { Locale } from './locale';

// Root error UI must not require the provider or a network request to render.
export const ERROR_COPY = {
  'zh-CN': { errorTitle: '出现了错误', errorBody: '加载页面时出现问题，请重试。', backHome: '返回首页', reload: '重试' },
  'zh-TW': { errorTitle: '發生錯誤', errorBody: '載入頁面時發生問題，請重試。', backHome: '返回首頁', reload: '重試' },
  ja: { errorTitle: 'エラーが発生しました', errorBody: 'ページの読み込み中に問題が発生しました。もう一度お試しください。', backHome: 'ホームに戻る', reload: '再試行' },
  en: { errorTitle: 'Something went wrong', errorBody: 'A problem occurred while loading this page. Please try again.', backHome: 'Back to home', reload: 'Try again' },
} satisfies Record<Locale, Record<'errorTitle' | 'errorBody' | 'backHome' | 'reload', string>>;