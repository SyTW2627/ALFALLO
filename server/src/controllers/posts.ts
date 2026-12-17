import { Response } from 'express';
import { Types } from 'mongoose';
import { AuthRequest, isAdmin } from '../middlewares/auth';
import { Post } from '../models/post';
import { Report, resolveReportsFor } from '../models/report';
import { avisarKudos, avisarComentario, olvidarAvisosDe } from '../notifications/personal';
import { Workout, WorkoutStatus } from '../models/workout';
import { User } from '../models/user';

// Datos que se rellenan al devolver un post: autor, entrenamiento con sus ejercicios y autores de comentarios
export const POPULATE = [
  { path: 'user', select: 'name' },
  { path: 'workout', populate: { path: 'exercises.exercise', select: 'name bodyPart' } },
  { path: 'comments.user', select: 'name' },
];

// Añade si el usuario que pide el post ya le ha dado kudos
export const conMiKudo = (post: any, userId?: string) => ({
  ...post.toJSON(),
  hasKudo: post.kudos.some((id: Types.ObjectId) => id.equals(userId)),
});

// POST /api/posts - Publicar un entrenamiento terminado
export const createPost = async (req: AuthRequest, res: Response) => {
  try {
    const userId = String(req.user?.id);
    // El id se convierte a texto: un objeto con operadores de MongoDB nunca llega a la consulta
    const workoutId = String(req.body?.workoutId ?? '');
    const { caption } = req.body;

    if (!workoutId || !Types.ObjectId.isValid(workoutId)) {
      return res.status(400).json({ message: 'Id de entrenamiento no válido' });
    }

    const workout = await Workout.findOne({ _id: workoutId, user: userId });
    if (!workout) {
      return res.status(404).json({ message: 'Entrenamiento no encontrado' });
    }
    if (workout.status !== WorkoutStatus.FINISHED) {
      return res.status(400).json({ message: 'Solo se pueden publicar entrenamientos terminados' });
    }

    const exists = await Post.findOne({ workout: workoutId });
    if (exists) {
      return res.status(409).json({ message: 'Este entrenamiento ya está publicado' });
    }

    const post = new Post({ user: userId, workout: workoutId, caption });
    await post.save();
    await post.populate(POPULATE);
    return res.status(201).json(conMiKudo(post, userId));
  } catch (error: any) {
    return res.status(400).json({ message: error.message || 'Error al publicar el entrenamiento' });
  }
};

// GET /api/posts/feed?page=1&limit=10 - Posts más recientes
export const getFeed = async (req: AuthRequest, res: Response) => {
  try {
    const userId = String(req.user?.id);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    // ?scope=following: solo los posts de la gente que sigues y los tuyos
    let filtro = {};
    if (req.query.scope === 'following') {
      const yo = await User.findById(userId).select('following');
      filtro = { user: { $in: [...(yo?.following ?? []), userId] } };
    }

    const posts = await Post.find(filtro)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate(POPULATE);

    return res.status(200).json(posts.map((p) => conMiKudo(p, userId)));
  } catch (error) {
    return res.status(500).json({ message: 'Error al obtener el feed', error });
  }
};

// GET /api/posts/:id - Un post con sus comentarios
export const getPostById = async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Id de post no válido' });
    }

    const post = await Post.findById(id).populate(POPULATE);
    if (!post) {
      return res.status(404).json({ message: 'Post no encontrado' });
    }
    return res.status(200).json(conMiKudo(post, String(req.user?.id)));
  } catch (error) {
    return res.status(500).json({ message: 'Error al obtener el post', error });
  }
};

// DELETE /api/posts/:id - Borrar un post propio, o cualquiera si eres administrador (el entrenamiento no se borra)
export const deletePost = async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const userId = String(req.user?.id);
    if (!Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Id de post no válido' });
    }

    const post = await Post.findById(id);
    // A quien no es el autor ni administrador se le responde 404, igual que si no existiera.
    if (!post || (!post.user.equals(userId) && !(await isAdmin(userId)))) {
      return res.status(404).json({ message: 'Post no encontrado' });
    }

    await post.deleteOne();
    await resolveReportsFor(post._id as Types.ObjectId, null, userId);
    await olvidarAvisosDe(post._id as Types.ObjectId);
    return res.status(200).json({ message: 'Post eliminado' });
  } catch (error) {
    return res.status(500).json({ message: 'Error al eliminar el post', error });
  }
};

// POST /api/posts/:id/kudos - Dar kudos (si ya lo había dado, no cambia nada)
export const giveKudo = async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Id de post no válido' });
    }

    const post = await Post.findByIdAndUpdate(
      id,
      { $addToSet: { kudos: String(req.user?.id) } },
      { returnDocument: 'after' }
    );
    if (!post) {
      return res.status(404).json({ message: 'Post no encontrado' });
    }
    await avisarKudos(post, String(req.user!.id));
    return res.status(200).json({ kudosCount: post.kudos.length, hasKudo: true });
  } catch (error) {
    return res.status(500).json({ message: 'Error al dar kudos', error });
  }
};

// DELETE /api/posts/:id/kudos - Quitar el kudos
export const removeKudo = async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Id de post no válido' });
    }

    const post = await Post.findByIdAndUpdate(
      id,
      { $pull: { kudos: String(req.user?.id) } },
      { returnDocument: 'after' }
    );
    if (!post) {
      return res.status(404).json({ message: 'Post no encontrado' });
    }
    return res.status(200).json({ kudosCount: post.kudos.length, hasKudo: false });
  } catch (error) {
    return res.status(500).json({ message: 'Error al quitar el kudos', error });
  }
};

// POST /api/posts/:id/comments - Comentar un post
export const addComment = async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const { text } = req.body;
    if (!Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Id de post no válido' });
    }

    const post = await Post.findById(id);
    if (!post) {
      return res.status(404).json({ message: 'Post no encontrado' });
    }

    post.comments.push({ user: String(req.user?.id), text });
    await post.save();
    const nuevo = post.comments[post.comments.length - 1];
    await avisarComentario(post, nuevo, String(req.user!.id));
    await post.populate({ path: 'comments.user', select: 'name' });

    return res.status(201).json(post.comments[post.comments.length - 1]);
  } catch (error: any) {
    return res.status(400).json({ message: error.message || 'Error al comentar' });
  }
};

// DELETE /api/posts/:id/comments/:commentId - Borrar un comentario (su autor, el dueño del post o un administrador)
export const deleteComment = async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const commentId = String(req.params.commentId);
    const userId = String(req.user?.id);
    if (!Types.ObjectId.isValid(id) || !Types.ObjectId.isValid(commentId)) {
      return res.status(400).json({ message: 'Id no válido' });
    }

    const post = await Post.findById(id);
    if (!post) {
      return res.status(404).json({ message: 'Post no encontrado' });
    }

    const comment = post.comments.id(commentId);
    if (!comment) {
      return res.status(404).json({ message: 'Comentario no encontrado' });
    }
    if (!comment.user.equals(userId) && !post.user.equals(userId) && !(await isAdmin(userId))) {
      return res.status(403).json({ message: 'No puedes borrar este comentario' });
    }

    comment.deleteOne();
    await post.save();
    await resolveReportsFor(post._id as Types.ObjectId, commentId, userId);
    await olvidarAvisosDe(post._id as Types.ObjectId, commentId);
    return res.status(200).json({ message: 'Comentario eliminado' });
  } catch (error) {
    return res.status(500).json({ message: 'Error al eliminar el comentario', error });
  }
};

/* ---------- Reportes ---------- */

async function crearReporte(
  req: AuthRequest,
  res: Response,
  datos: { post: Types.ObjectId; comment: Types.ObjectId | null; autor: Types.ObjectId; contenido: string }
) {
  const userId = String(req.user?.id);
  if (datos.autor.equals(userId)) {
    return res.status(400).json({ message: 'No puedes reportar tu propio contenido' });
  }
  try {
    await Report.create({
      ...datos,
      contenido: datos.contenido.slice(0, 500),
      reportadoPor: userId,
      motivo: req.body?.motivo,
      detalle: typeof req.body?.detalle === 'string' ? req.body.detalle.trim() || undefined : undefined,
    });
    return res.status(201).json({ message: 'Gracias. Un administrador lo revisará.' });
  } catch (error: any) {
    if (error?.code === 11000) return res.status(409).json({ message: 'Ya lo habías reportado' });
    if (error?.name === 'ValidationError') {
      const primero: any = Object.values(error.errors)[0];
      return res.status(400).json({ message: primero?.message ?? 'Datos no válidos' });
    }
    throw error;
  }
}

// POST /api/posts/:id/report - Reportar una publicación
export const reportPost = async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Id de post no válido' });
    }
    const post = await Post.findById(id).populate({ path: 'workout', select: 'title' });
    if (!post) {
      return res.status(404).json({ message: 'Post no encontrado' });
    }
    const titulo = (post.workout as any)?.title;
    return await crearReporte(req, res, {
      post: post._id as Types.ObjectId,
      comment: null,
      autor: post.user,
      contenido: post.caption || (titulo ? `(sin texto) Entrenamiento: ${titulo}` : '(sin texto)'),
    });
  } catch (error) {
    return res.status(500).json({ message: 'Error al enviar el reporte', error });
  }
};

// POST /api/posts/:id/comments/:commentId/report - Reportar un comentario
export const reportComment = async (req: AuthRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const commentId = String(req.params.commentId);
    if (!Types.ObjectId.isValid(id) || !Types.ObjectId.isValid(commentId)) {
      return res.status(400).json({ message: 'Id no válido' });
    }
    const post = await Post.findById(id);
    const comment = post?.comments.id(commentId);
    if (!post || !comment) {
      return res.status(404).json({ message: 'Comentario no encontrado' });
    }
    return await crearReporte(req, res, {
      post: post._id as Types.ObjectId,
      comment: comment._id,
      autor: comment.user,
      contenido: comment.text,
    });
  } catch (error) {
    return res.status(500).json({ message: 'Error al enviar el reporte', error });
  }
};