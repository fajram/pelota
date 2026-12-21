import type { Node } from '@xyflow/react'
import type { DrawingData, FileData, HeadingData, IdeaData, PrimerData, SourceData } from './model'

export type { DrawingData, FileData, HeadingData, IdeaData, PrimerData, SourceData }

export type IdeaNode = Node<IdeaData, 'idea'>
export type SourceNode = Node<SourceData, 'source'>
/** A file on the canvas: a text file (AGENTS.md is one), an image, or a saved conversation. */
export type FileNode = Node<FileData, 'file'>
/** A pencil sketch. */
export type DrawingNode = Node<DrawingData, 'drawing'>
/** A heading: text on a board that holds the cards below it in its column. */
export type HeadingNode = Node<HeadingData, 'heading'>
/** A box: one project, like a desktop (post-its, files, images, sketches, sources inside). */
export type PrimerNode = Node<PrimerData, 'primer'>
export type AppNode = IdeaNode | SourceNode | FileNode | DrawingNode | HeadingNode | PrimerNode
