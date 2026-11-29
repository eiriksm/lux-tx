<?php

namespace App\Tests\Controller;

use App\Controller\TransmitController;
use App\Tests\Support\RecordingHub;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Symfony\Component\HttpFoundation\Request;

class TransmitControllerTest extends TestCase
{
    private RecordingHub $hub;

    protected function setUp(): void
    {
        $this->hub = new RecordingHub();
    }

    private function controller(): TransmitController
    {
        return new TransmitController($this->hub);
    }

    public function testPublishRejectsMissingId(): void
    {
        $response = $this->controller()->publish(Request::create('/api/transmit', 'POST'));

        $this->assertSame(400, $response->getStatusCode());
        $this->assertSame(['error' => 'missing id'], json_decode($response->getContent(), true));
    }

    #[DataProvider('invalidIdProvider')]
    public function testPublishRejectsInvalidId(string $id): void
    {
        $response = $this->controller()->publish(Request::create('/api/transmit?id=' . urlencode($id), 'POST'));

        $this->assertSame(400, $response->getStatusCode());
        $this->assertSame(['error' => 'invalid id'], json_decode($response->getContent(), true));
    }

    public function testPublishRejectsMissingBody(): void
    {
        $response = $this->controller()->publish(Request::create('/api/transmit?id=abc123', 'POST'));

        $this->assertSame(400, $response->getStatusCode());
        $this->assertSame(['error' => 'invalid text'], json_decode($response->getContent(), true));
    }

    public function testPublishRejectsNonStringText(): void
    {
        $request = Request::create('/api/transmit?id=abc123', 'POST', [], [], [], [], json_encode(['text' => 42]));

        $response = $this->controller()->publish($request);

        $this->assertSame(400, $response->getStatusCode());
        $this->assertSame(['error' => 'invalid text'], json_decode($response->getContent(), true));
    }

    public function testPublishRejectsEmptyText(): void
    {
        $request = Request::create('/api/transmit?id=abc123', 'POST', [], [], [], [], json_encode(['text' => '']));

        $response = $this->controller()->publish($request);

        $this->assertSame(400, $response->getStatusCode());
        $this->assertSame(['error' => 'invalid text'], json_decode($response->getContent(), true));
    }

    public function testPublishRejectsInvalidJsonBody(): void
    {
        $request = Request::create('/api/transmit?id=abc123', 'POST', [], [], [], [], 'not json');

        $response = $this->controller()->publish($request);

        $this->assertSame(400, $response->getStatusCode());
        $this->assertSame(['error' => 'invalid text'], json_decode($response->getContent(), true));
    }

    public function testPublishSendsPayloadToTheChannelTopic(): void
    {
        $request = Request::create('/api/transmit?id=abc123', 'POST', [], [], [], [], json_encode(['text' => 'hello world']));

        $response = $this->controller()->publish($request);

        $this->assertSame(200, $response->getStatusCode());
        $this->assertSame(['ok' => true, 'id' => 'abc123', 'text' => 'hello world'], json_decode($response->getContent(), true));
        $this->assertCount(1, $this->hub->updates);
        $this->assertSame(['transmit/abc123'], $this->hub->updates[0]->getTopics());
        $this->assertSame(['text' => 'hello world'], json_decode($this->hub->updates[0]->getData(), true));
        $this->assertFalse($this->hub->updates[0]->isPrivate());
    }

    public function testPublishIncludesCallbackUrlInPayloadOnly(): void
    {
        $request = Request::create('/api/transmit?id=abc123', 'POST', [], [], [], [], json_encode(['text' => 'hi', 'callbackUrl' => 'https://example.com/cb']));

        $response = $this->controller()->publish($request);

        $this->assertSame(['ok' => true, 'id' => 'abc123', 'text' => 'hi'], json_decode($response->getContent(), true));
        $this->assertSame(
            ['text' => 'hi', 'callbackUrl' => 'https://example.com/cb'],
            json_decode($this->hub->updates[0]->getData(), true),
        );
    }

    public function testRejectedPublishPublishesNothing(): void
    {
        $this->controller()->publish(Request::create('/api/transmit?id=abc!', 'POST', [], [], [], [], json_encode(['text' => 'hi'])));

        $this->assertSame([], $this->hub->updates);
    }

    public static function invalidIdProvider(): array
    {
        return [
            'contains punctuation' => ['abc!'],
            'contains slash' => ['abc/def'],
            'contains space' => ['abc def'],
            'too long' => [str_repeat('a', 65)],
        ];
    }
}
