import React, { useEffect, useState } from 'react';
import { Pressable, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { errorText, type HostApi } from '@learnt/protocol';
import { Prose } from './markdown/Prose';

type Review = { id: string; number: number; version: number; prompt: string; answer: string | null; feedback: string };

export function PracticeHistory({ api, lessonId, sequence, textStyle, labelStyle }: {
  api: HostApi; lessonId: string; sequence: number; textStyle: StyleProp<TextStyle>; labelStyle: StyleProp<TextStyle>;
}) {
  const [open, setOpen] = useState(false);
  const [reviews, setReviews] = useState<Review[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let active = true;
    async function load() {
      const { questions } = await api.questions(lessonId);
      const saved = questions.flatMap(({ question, attempts }) => attempts.flatMap((attempt) =>
        attempt.offline?.feedback ? [{ question, attempt, feedback: attempt.offline.feedback }] : []));
      const next = await Promise.all(saved.map(async ({ question, attempt, feedback }) => ({
        id: attempt.id, number: attempt.number, version: attempt.questionVersion, answer: attempt.answer, feedback,
        prompt: (question.version === attempt.questionVersion ? question : (await api.attempt(lessonId, attempt.id)).question).prompt,
      })));
      if (active) {
        setReviews(next);
        setError('');
      }
    }
    void load().catch((cause) => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [api, lessonId, open, sequence]);

  return <View style={{ gap: 8 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
      <Text style={labelStyle}>{open ? 'Hide downloaded practice history' : 'Downloaded practice history'}</Text>
    </Pressable>
    {open && <>
      {error ? <Text accessibilityRole="alert" style={textStyle}>{error}</Text>
        : !reviews?.length && <Text style={textStyle}>{reviews ? 'No saved tutor feedback for this lesson.' : 'Loading practice history…'}</Text>}
      {reviews?.map((review) => <View key={review.id} style={{ gap: 4 }}>
        <Prose style={textStyle} text={review.prompt} copy />
        <Text style={textStyle}>Version {review.version} · Attempt {review.number}</Text>
        <Text selectable style={textStyle}>{review.answer}</Text>
        <Text accessibilityRole="header" style={textStyle}>Tutor feedback</Text>
        <Prose style={textStyle} text={review.feedback} copy />
      </View>)}
    </>}
  </View>;
}
