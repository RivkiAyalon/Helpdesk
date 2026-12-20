import { Link } from 'react-router'

export default function NotFoundPage() {
  return (
    <main className="px-4 py-16">
      <div className="mx-auto max-w-xl">
        <h1 className="text-3xl font-bold">הדף לא נמצא</h1>
        <Link to="/" className="mt-4 inline-block text-blue-700 underline">
          חזרה ללוח הבקרה
        </Link>
      </div>
    </main>
  )
}
