<?php

namespace App\Controller;

use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpKernel\Attribute\AsController;
use Symfony\Component\Mercure\HubInterface;
use Symfony\Component\Mercure\Update;
use Symfony\Component\Routing\Attribute\Route;

/**
 * Publishes messages to a channel's Mercure topic. Browsers subscribe to the
 * hub directly (see HomeController), so there is no subscribe endpoint here.
 */
#[AsController]
class TransmitController
{
    // Ids are short and guessable on purpose — that's the pairing mechanism.
    // This only bounds their shape so they can't become arbitrary topic names.
    private const ID_PATTERN = '/^[A-Za-z0-9]{1,64}$/';

    public function __construct(
        private readonly HubInterface $hub,
    ) {
    }

    public static function topic(string $id): string
    {
        return "transmit/$id";
    }

    #[Route('/api/transmit', name: 'transmit_publish', methods: ['POST'])]
    public function publish(Request $request): JsonResponse
    {
        $id = $request->query->get('id');
        if ($id === null || $id === '') {
            return new JsonResponse(['error' => 'missing id'], 400);
        }
        if (!preg_match(self::ID_PATTERN, $id)) {
            return new JsonResponse(['error' => 'invalid id'], 400);
        }

        $body = json_decode($request->getContent(), true) ?? [];
        $text = $body['text'] ?? null;
        if (!is_string($text) || $text === '') {
            return new JsonResponse(['error' => 'invalid text'], 400);
        }

        $callbackUrl = $body['callbackUrl'] ?? null;
        $callbackUrl = is_string($callbackUrl) ? $callbackUrl : null;

        $payload = json_encode(array_filter([
            'text' => $text,
            'callbackUrl' => $callbackUrl,
        ], static fn ($v) => $v !== null));
        $this->hub->publish(new Update(self::topic($id), $payload));

        return new JsonResponse(['ok' => true, 'id' => $id, 'text' => $text]);
    }
}
